const {execFileSync} = require('node:child_process');
const {existsSync, realpathSync} = require('node:fs');
const {basename, dirname, join, relative, isAbsolute, sep} = require('node:path');
function proToolsVersion() {
  try {
    const version = execFileSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print :CFBundleShortVersionString', '/Applications/Pro Tools.app/Contents/Info.plist'
    ], {encoding:'utf8', timeout:1000, stdio:['ignore','pipe','ignore']}).trim();
    return version;
  } catch {
    return null;
  }
}
const version = proToolsVersion();
const legacy = process.env.SLIP_SOUND_PTSL3 === '1' || /^(?:20)?24\.3(?:\.|$)/.test(version || '');
const legacyHelper = join(__dirname, 'pro-tools-spot-legacy');
const serving = process.argv[2] === '--serve';
let requestId;
function capabilities() {
  return {version, directSpot: Boolean(version) && (!legacy || existsSync(legacyHelper))};
}
if (process.argv[2] === '--capabilities') {
  console.log(JSON.stringify(capabilities()));
  process.exit(0);
}
const {readMediaIdentity, assertMediaIdentity, copyUniqueMedia} = require('./media-identity.cjs');
let lastProgressTime = 0;
function reportProgress(phase, message, completed, total, unit) {
  if (!process.stderr?.write) return;
  const now = Date.now();
  if (phase === 'verify' && completed !== 0 && completed !== total && now - lastProgressTime < 100) return;
  lastProgressTime = now;
  process.stderr.write('SLIP_SOUND_PROGRESS ' + JSON.stringify({phase,message,completed,total,unit,requestId}) + '\n');
}
function verifyMedia(path, identity) {
  return assertMediaIdentity(path, identity, {onProgress:(completed,total) =>
    reportProgress('verify', 'Final media verification…', completed, total, 'bytes')});
}
const http2 = require('node:http2');
let server;
function connection() {
  if (!server || server.destroyed || server.closed) {
    session = '';
    const client = server = http2.connect('http://127.0.0.1:31416');
    client.on('error', () => {});
    client.on('close', () => { if (server === client) { server = undefined; session = ''; } });
  }
  return server;
}
function resetConnection() {
  const old = server;
  server = undefined;
  session = '';
  old?.destroy();
}
function varint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  return Buffer.from([...bytes, value]);
}
function number(field, value) {
  return Buffer.concat([varint(field * 8), varint(value)]);
}
function data(field, value) {
  const bytes = Buffer.from(value);
  return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
}
function fields(bytes) {
  let offset = 0;
  function read() {
    let result = 0;
    for (let multiplier = 1; offset < bytes.length; multiplier *= 128) {
      const byte = bytes[offset++];
      result += (byte & 127) * multiplier;
      if (byte < 128) return result;
    }
    throw Error('Truncated response');
  }
  const result = {};
  while (offset < bytes.length) {
    const tag = read();
    const field = Math.floor(tag / 8);
    if (tag % 8 === 0) result[field] = read();
    else if (tag % 8 === 2) {
      const length = read();
      result[field] = bytes.subarray(offset, offset + length);
      offset += length;
    } else throw Error('Unsupported response field');
  }
  return result;
}
let session = '';
async function call(command, body) {
  const client = connection();
  const header = Buffer.concat([number(2, command), ...(legacy ? [number(3, 3)] : [number(3, 2026), number(5, 4)]), data(4, session)]);
  const payload = Buffer.concat([data(1, header), ...(body ? [data(2, JSON.stringify(body))] : [])]);
  const frame = Buffer.alloc(5);
  frame.writeUInt32BE(payload.length, 1);
  const request = client.request({':method':'POST', ':path':'/ptsl.PTSL/SendGrpcRequest', 'content-type':'application/grpc', te:'trailers'});
  request.setTimeout(12000, () => request.destroy(Error('Pro Tools timeout')));
  let status;
  request.on('response', headers => { status = headers['grpc-status']; });
  request.on('trailers', headers => { status = headers['grpc-status']; });
  request.end(Buffer.concat([frame, payload]));
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (status !== '0' || bytes.length < 5) throw Error('gRPC status ' + status);
  const result = fields(bytes.subarray(5));
  const statusCode = fields(result[1])[3];
  const messages = JSON.parse(result[3]?.toString() || '{}').errors || [];
  const failures = messages.filter(message => !message.is_warning);
  if (statusCode !== 3 || failures.length) {
    throw Error((failures.length ? failures : messages).map(message => message.command_error_message).join(' ') || 'Pro Tools rejected the command.');
  }
  return JSON.parse(result[2]?.toString() || '{}');
}
let importStarted = false;
let placedChannels = 0;
let totalChannels = 0;
async function spot(args = process.argv.slice(2)) {
  const stacking = args[0] === '--stack';
  const [wav, sampleRate, bitDepth, channelCount, channelMask, expectedTarget, frames, sourceStart = '0', sourceEnd = frames, identityJson, sequenceJson, syncOffsetArg] = args.slice(stacking ? 1 : 0);
  const stack = stacking ? JSON.parse(wav) : null;
  if (stacking && (!Array.isArray(stack) || stack.length < 2 || stack.length > 32 ||
      stack.some(path => typeof path !== 'string' || !isAbsolute(path)) || new Set(stack).size !== stack.length ||
      channelCount !== '1' || channelMask !== '4' || !expectedTarget)) {
    throw Error('Expected 2 to 32 distinct mono WAVs and a captured Pro Tools target.');
  }
  totalChannels = stack?.length || 0;
  const pathOnly = wav === '--session-path';
  const inspecting = pathOnly || wav === '--session';
  const sequence = sequenceJson === undefined || sequenceJson === 'null' ? undefined : JSON.parse(sequenceJson);
  if (sequence !== undefined && (!sequence || typeof sequence !== 'object' || Array.isArray(sequence)))
    throw Error('Invalid consecutive Spot position.');
  const syncOffset = syncOffsetArg === undefined ? 0 : Number(syncOffsetArg);
  if ((syncOffsetArg !== undefined && !/^\d+$/.test(syncOffsetArg)) || !Number.isSafeInteger(syncOffset) || syncOffset < 0 || (sequence && syncOffset))
    throw Error('Invalid Sync Point offset.');
  const anchor = sequence ? JSON.parse(expectedTarget) : undefined;
  const sampleLocation = value => typeof value === 'string' && /^\d{1,32}$/.test(value);
  if (sequence && (!sampleLocation(sequence.position) || !Array.isArray(anchor) || anchor.length !== 6 ||
      !sampleLocation(anchor[2]) || !sampleLocation(anchor[3]) || BigInt(sequence.position) < BigInt(anchor[2]) ||
      (sequence.previous ? !sampleLocation(sequence.previous.start) || !sampleLocation(sequence.previous.end) ||
        BigInt(sequence.previous.start) < BigInt(anchor[2]) || BigInt(sequence.previous.end) <= BigInt(sequence.previous.start) ||
        BigInt(sequence.previous.end) !== BigInt(sequence.position) : BigInt(sequence.position) !== BigInt(anchor[2])))) {
    throw Error('Invalid consecutive Spot position.');
  }
  const previousSelection = sequence?.previous ? { ...sequence.previous, anchorStart:anchor[2], originalEnd:anchor[3] } : undefined;
  const formats = legacy ? {1:'TF_Mono', 2:'TF_Stereo', 6:'TF_5_1'} : {1:'TFormat_Mono', 2:'TFormat_Stereo', 6:'TFormat_5_1'};
  const format = formats[channelCount];
  if (!inspecting && (!format || (channelCount === '6' && channelMask !== '63'))) {
    throw Error('Direct placement supports mono, stereo and standard interleaved 5.1 WAV.');
  }
  const depths = {Bit16:16, Bit24:24, Bit32Float:32, BDepth_16:16, BDepth_24:24, BDepth_32Float:32};
  const expectedDepth = {16:16, 24:24, 32:32}[bitDepth];
  if (!inspecting && !expectedDepth) throw Error('Choose a supported WAV bit depth.');
  if (legacy && !inspecting && !existsSync(legacyHelper)) {
    throw Error('The Pro Tools 2024.3 Spot helper is missing. Install the updated macOS build.');
  }
  connection();
  if (!session) {
    if (legacy) await call(13);
    const registration = await call(70, {company_name:'Slip Sound PT', application_name:'Slip Sound PT'});
    session = registration.session_id;
    if (!session) throw Error('Could not connect to Pro Tools.');
  }
  if (pathOnly) {
    const {session_path} = await call(43);
    return {sessionPath: session_path?.path ? realpathSync(session_path.path) : undefined};
  }
  async function target(ownSelection) {
    // These are independent read-only requests. Keep all target/transport checks,
    // but avoid seven network round trips in series for each fresh snapshot.
    const [pathInfo, rateInfo, depthInfo, selectionInfo, trackInfo, editInfo, transport] = await Promise.all([
      call(43), call(35), call(36), legacy ? call(82, {time_scale:'Samples'}) : call(131, {location_type:'TLType_Samples'}),
      call(3, legacy ? {
      pagination_request: {limit:1000, offset:0},
      track_filter_list: [{filter:'Selected', is_inverted:false}],
      is_filter_list_additive: false
      } : undefined), legacy ? call(79) : undefined, legacy ? call(59) : undefined
    ]);
    const {session_path} = pathInfo;
    const {sample_rate} = rateInfo;
    const {current_setting} = depthInfo;
    const {in_time, out_time} = selectionInfo;
    const {track_list} = trackInfo;
    const selectedStates = legacy
      ? ['SetExplicitly', 'SetExplicitlyAndImplicitly', 'SetImplicitly']
      : ['TAState_SetExplicitly', 'TAState_SetExplicitlyAndImplicitly'];
    const selected = (track_list || []).filter(track => selectedStates.includes(track.track_attributes?.is_selected));
    const audioType = legacy ? 'TT_Audio' : 'TType_Audio';
    const rate = Number(String(sample_rate).replace(/^(SR_|SRate_)/, ''));
    const depth = depths[current_setting];
    const validSelection = /^\d+$/.test(in_time) && /^\d+$/.test(out_time) && BigInt(out_time) >= BigInt(in_time);
    let position = validSelection ? in_time : null;
    let selectionEnd = validSelection ? out_time : null;
    // Spot may select its newly placed region or collapse the cursor at its end.
    // Accept only those exact states from our preceding send; other moves abort.
    if (ownSelection && ((ownSelection.anchorStart !== undefined && in_time === ownSelection.anchorStart && out_time === ownSelection.originalEnd) ||
        (in_time === ownSelection.start && out_time === ownSelection.start) ||
        (in_time === ownSelection.start && out_time === ownSelection.end) ||
        (in_time === ownSelection.end && out_time === ownSelection.end))) {
      position = ownSelection.anchorStart ?? ownSelection.start;
      selectionEnd = ownSelection.originalEnd;
    }
    if (legacy) {
      const {edit_mode_options} = editInfo;
      if (!edit_mode_options?.link_track_and_edit_selection || !edit_mode_options?.link_timeline_and_edit_selection) {
        throw Error('Enable Link Track and Edit Selection and Link Timeline and Edit Selection in Pro Tools.');
      }
      if (transport.current_setting !== 'TS_TransportStopped') throw Error('Stop Pro Tools before placing audio.');
    }
    if (!session_path?.path) throw Error('Open a saved Pro Tools session.');
    const sessionPath = realpathSync(session_path.path);
    if (inspecting) {
      const track = selected.length === 1 && selected[0].type === audioType ? selected[0] : null;
      return {
        sessionPath,
        sampleRate: rate,
        bitDepth: depth,
        name: track?.name ?? null,
        channels: Object.entries(formats).find(([, value]) => value === track?.format)?.[0] * 1 || null,
        position,
        selectionEnd,
        requiresPersistentSource: true,
        token: JSON.stringify([sessionPath, track?.id, position, selectionEnd, sample_rate, current_setting])
      };
    }
    if (rate !== Number(sampleRate) || depth !== expectedDepth) {
      throw Error('Match the Pro Tools session format (' + rate + ' Hz, ' + depth + ').');
    }
    if (!position) throw Error('Choose an edit cursor or time selection in Pro Tools.');
    if (selected.length !== 1 || selected[0].type !== audioType || selected[0].format !== format || !selected[0].id) {
      const layout = {1:'mono', 2:'stereo', 6:'5.1'}[channelCount];
      const compatible = track_list.filter(track => track.type === audioType && track.format === format);
      const names = compatible.map(track => '“' + track.name + '”').join(', ');
      throw Error('Select one ' + layout + ' audio track by clicking its name in Pro Tools.' +
        (names ? ' Compatible tracks: ' + names + '.' : ' Create a ' + layout + ' audio track first.'));
    }
    return {position, selectionEnd, selectionStart:in_time, track:selected[0].id, name:selected[0].name, path:sessionPath,
      token:JSON.stringify([sessionPath, selected[0].id, position, selectionEnd, sample_rate, current_setting])};
  }
  const before = await target(previousSelection);
  if (inspecting) return {target:before};
  if (wav === '--check-target') return {message:before.name};
  if (expectedTarget && expectedTarget !== before.token) {
    throw Error('The Pro Tools target changed. Refresh the target before placing.');
  }
  const sessionAudioFolder = realpathSync(join(dirname(before.path), 'Audio Files'));
  const mediaFrames = Number(frames);
  const startFrame = Number(sourceStart);
  const availableEnd = Number(sourceEnd);
  if (!Number.isSafeInteger(mediaFrames) || mediaFrames < 1 || !Number.isSafeInteger(startFrame) ||
      !Number.isSafeInteger(availableEnd) || startFrame < 0 || availableEnd <= startFrame || availableEnd > mediaFrames) {
    throw Error('Invalid source region within the complete prepared WAV.');
  }
  const fillLength = sequence ? 0n : BigInt(before.selectionEnd) - BigInt(before.position);
  // A Pro Tools time selection always takes priority over source Sync Point placement.
  const effectiveSyncOffset = fillLength > 0n ? 0 : syncOffset;
  if (effectiveSyncOffset > availableEnd - startFrame) throw Error('The Sync Point is outside the prepared region.');
  const placementPosition = sequence?.position ?? String(BigInt(before.position) - BigInt(effectiveSyncOffset));
  if (BigInt(placementPosition) < 0n) throw Error('The Sync Point would place the clip before timeline sample zero. Move the Pro Tools cursor later.');
  const sampleCount = fillLength > 0n
    ? Math.min(availableEnd - startFrame, Number(fillLength > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : fillLength))
    : availableEnd - startFrame;
  const stopFrame = startFrame + sampleCount;
  if (legacy && stopFrame > 2147483647) {
    throw Error('This source region is too long for the Pro Tools 2024.3 Spot protocol range.');
  }
  const expectedIdentities = identityJson ? JSON.parse(identityJson) : null;
  if (expectedIdentities && (!Array.isArray(expectedIdentities) || expectedIdentities.length !== (stacking ? stack.length : 1))) {
    throw Error('Invalid prepared media fingerprints.');
  }
  async function expectedIdentity(path, index) {
    const identity = expectedIdentities?.[index] ?? await readMediaIdentity(path);
    await verifyMedia(path, identity);
    return identity;
  }
  async function verifiedImport(path, identity, usedIds = new Set()) {
    async function attempt(input) {
      await verifyMedia(input, identity);
      const inSession = dirname(input) === sessionAudioFolder;
      reportProgress('place', 'Waiting for Pro Tools to import the media…');
      importStarted = true;
      const imported = await call(123, {file_list:[input],
        audio_operations:inSession ? 'AOperations_AddAudio' : 'AOperations_CopyAudio',
        ...(!inSession ? {destination_path:sessionAudioFolder} : {})});
      const files = imported.file_list?.flatMap(entry => entry.destination_file_list || []) || [];
      const ids = files.flatMap(file => file.clip_id_list || []);
      if (imported.failure_list?.length || !files.length || ids.length !== Number(channelCount) ||
          ids.some(id => !id || usedIds.has(id)) || new Set(ids).size !== ids.length) {
        throw Object.assign(new Error('Pro Tools did not return distinct, verifiable clip IDs.'), {code:'MEDIA_IDENTITY_UNVERIFIED'});
      }
      const checked = new Set();
      try {
        for (const file of files) {
          if (!file.file_path) throw Error('No media reference path.');
          const actual = realpathSync(file.file_path);
          if (dirname(actual) !== sessionAudioFolder || (!inSession && actual === input)) throw Error('Invalid session reference.');
          if (!checked.has(actual)) {
            await verifyMedia(actual, identity);
            checked.add(actual);
          }
        }
      } catch (cause) {
        throw Object.assign(new Error('Pro Tools returned an unverified media reference (session Audio Files path or content mismatch).', {cause}),
          {code:'MEDIA_IDENTITY_UNVERIFIED'});
      }
      return files;
    }
    try { return await attempt(path); }
    catch (error) {
      if (error.code !== 'MEDIA_IDENTITY_UNVERIFIED') throw error;
      // Only this not-yet-spotted channel is retried. A fresh unique name avoids
      // any filename-based reuse in the Clip List; the source must still match.
      reportProgress('place', 'Creating a fresh verified session copy…');
      const fresh = await copyUniqueMedia(path, sessionAudioFolder, identity);
      return attempt(fresh.path);
    }
  }
  async function regionClips(files, originalIds, path) {
    if (startFrame === 0 && stopFrame === mediaFrames) return originalIds;
    const info = [];
    let destinationChannel = 0;
    for (const file of files) {
      if (!file.file_id || !file.clip_id_list?.length) throw Error('Pro Tools did not identify the full source media.');
      for (let channel = 0; channel < file.clip_id_list.length; channel++) {
        const start = {position:startFrame, time_type:'BTType_Samples'};
        const end = {position:stopFrame, time_type:'BTType_Samples'};
        info.push({file_id:file.file_id, src_start_point:start, src_end_point:end, src_sync_point:start,
          start_point:start, end_point:end, src_channel:{index:channel}, dst_channel:{index:destinationChannel++}});
      }
    }
    const stem = {1:'SFormat_Mono', 2:'SFormat_Stereo', 6:'SFormat_5_1'}[channelCount];
    reportProgress('place', 'Creating the editable region in Pro Tools…');
    const created = await call(127, {clip_list:[{name:basename(path, '.wav'), channel_format:stem, clip_info:info}]});
    const ids = created.clip_list?.flatMap(clip => clip.clip_ids || []) || [];
    if (created.clip_list?.length !== 1 || !ids.length || ids.length > Number(channelCount) ||
        ids.some(id => !id) || new Set(ids).size !== ids.length) throw Error('Pro Tools did not return the new region IDs.');
    return ids;
  }
  if (stacking) {
    const sources = stack.map(path => realpathSync(path));
    if (new Set(sources).size !== sources.length) throw Error('Stacked channels must use distinct WAVs.');
    let authorization;
    const identities = [];
    const options = {encoding:'utf8', timeout:70000, maxBuffer:256 * 1024};
    if (legacy) {
      for (const source of sources) {
        const localPath = relative(sessionAudioFolder, source);
        if (!localPath || localPath === '..' || localPath.startsWith('..' + sep) || isAbsolute(localPath)) {
          throw Error('Prepare every channel in the session Audio Files folder before placing.');
        }
      }
      for (const [index, source] of sources.entries()) identities.push(await expectedIdentity(source, index));
      reportProgress('place', 'Waiting for Pro Tools authorization…');
      authorization = JSON.parse(execFileSync(legacyHelper, ['--authorize'], options));
      if (authorization.error) return authorization;
      if (!authorization.authorized || !Number.isInteger(authorization.pid) || authorization.pid < 1) {
        throw Error('Could not authorize the Pro Tools Spot connection.');
      }
    }
    const ownSelection = {start:placementPosition, end:String(BigInt(placementPosition) + BigInt(sampleCount)),
      originalEnd:before.selectionEnd, ...((sequence || effectiveSyncOffset) ? {anchorStart:before.position} : {})};
    const importedIds = new Set();
    for (const [index, source] of sources.entries()) {
      if (legacy) await verifyMedia(source, identities[index]);
      const current = await target(placedChannels ? ownSelection : previousSelection);
      if (current.token !== before.token) throw Error('The Pro Tools target changed during channel placement.');
      if (legacy) {
        // SMSt is a signed offset from the current insertion. Compensate only
        // for the exact cursor/selection transition caused by our previous Spot.
        const offset = String(BigInt(placementPosition) - BigInt(current.selectionStart));
        reportProgress('place', `Placing channel ${index + 1}/${sources.length} in Pro Tools…`, placedChannels, sources.length, 'channels');
        importStarted = true;
        const nativeArgs = [source, String(stopFrame), String(authorization.pid), offset];
        if (startFrame) nativeArgs.push(String(startFrame));
        const result = JSON.parse(execFileSync(legacyHelper, nativeArgs, options));
        if (result.error || !result.message) {
          return {error:`${placedChannels} of ${sources.length} channels confirmed. ${result.error || 'Placement status unknown.'} Check the Clip List and timeline.`,
            retryable:placedChannels === 0 && result.retryable === true};
        }
      } else {
        const identity = await expectedIdentity(source, index);
        const files = await verifiedImport(source, identity, importedIds);
        let clips = files.flatMap(file => file.clip_id_list || []);
        if (files.length !== 1 || clips.length !== 1 || importedIds.has(clips[0])) {
          throw Error('Pro Tools did not confirm a distinct mono clip for this channel.');
        }
        importedIds.add(clips[0]);
        clips = await regionClips(files, clips, source);
        if ((await target(placedChannels ? ownSelection : previousSelection)).token !== before.token) {
          throw Error('The Pro Tools target changed during import.');
        }
        await call(124, {src_clips:clips, dst_track_id:before.track,
          dst_location_data:{location_type:'SLType_Start', location:{time_type:'TLType_Samples', location:placementPosition}}});
      }
      placedChannels++;
      reportProgress('place', `Confirmed ${placedChannels}/${sources.length} channels.`, placedChannels, sources.length, 'channels');
    }
    return {message:`Placed ${placedChannels} channels on ${before.name} at sample ${placementPosition}, in source order.`,
      retryable:false};
  }
  if (legacy) {
    if (!expectedTarget) throw Error('Refresh the Pro Tools target before placing.');
    const source = realpathSync(wav);
    const localPath = relative(sessionAudioFolder, source);
    if (!localPath || localPath === '..' || localPath.startsWith('..' + sep) || isAbsolute(localPath)) {
      throw Error('Prepare this WAV in the session Audio Files folder before placing it.');
    }
    const options = {encoding:'utf8', timeout:70000, maxBuffer:256 * 1024};
    const identity = await expectedIdentity(source, 0);
    reportProgress('place', 'Waiting for Pro Tools authorization…');
    const authorization = JSON.parse(execFileSync(legacyHelper, ['--authorize'], options));
    if (authorization.error) return authorization;
    if (!authorization.authorized || !Number.isInteger(authorization.pid) || authorization.pid < 1) {
      throw Error('Could not authorize the Pro Tools Spot connection.');
    }
    // Consent can take time. Re-read the session, selected track and cursor after the prompt.
    reportProgress('place', 'Rechecking the Pro Tools session and target…');
    // The legacy Apple Event references this persistent WAV; it does not promise an independent copy.
    await verifyMedia(source, identity);
    const current = await target(previousSelection);
    if (current.token !== before.token) throw Error('The Pro Tools target changed. Refresh the target before placing.');
    reportProgress('place', 'Waiting for Pro Tools to place the clip…');
    importStarted = true;
    const nativeArgs = [source, String(stopFrame), String(authorization.pid)];
    if (sequence || startFrame || effectiveSyncOffset) nativeArgs.push(String(BigInt(placementPosition) - BigInt(current.selectionStart)));
    if (startFrame) nativeArgs.push(String(startFrame));
    const result = JSON.parse(execFileSync(legacyHelper, nativeArgs, options));
    if (result.message && !result.error) reportProgress('place', 'Pro Tools confirmed the clip.', 1, 1, 'channels');
    return result;
  }
  const source = realpathSync(wav);
  const identity = await expectedIdentity(source, 0);
  const files = await verifiedImport(source, identity);
  let clips = files.flatMap(file => file.clip_id_list || []);
  clips = await regionClips(files, clips, wav);
  const current = await target(previousSelection);
  if (current.token !== before.token) {
    throw Error('The Pro Tools target changed during import.');
  }
  reportProgress('place', 'Waiting for Pro Tools to place the clip…');
  await call(124, {
    src_clips:clips, dst_track_id:before.track,
    dst_location_data:{location_type:'SLType_Start', location:{time_type:'TLType_Samples', location:placementPosition}}
  });
  reportProgress('place', 'Pro Tools confirmed the clip.', 1, 1, 'channels');
  return {message:'Placed on ' + before.name + ' at sample ' + placementPosition + '.'};
}
function failure(error) {
  const suffix = importStarted ? ' Check the Pro Tools Clip List and timeline before preparing another transfer.' : '';
  const progress = totalChannels && importStarted ? `${placedChannels} of ${totalChannels} channels confirmed. ` : '';
  return {error:progress + error.message + suffix, retryable:!importStarted};
}
if (serving) {
  async function serve() {
    const lines = require('node:readline').createInterface({input:process.stdin, crlfDelay:Infinity, terminal:false});
    try {
      for await (const line of lines) {
        if (line.length > 1024 * 1024) throw Error('Helper request is too large.');
        const request = JSON.parse(line);
        if (!Number.isSafeInteger(request.id) || !Array.isArray(request.args) ||
            request.args.length > 64 || request.args.some(value => typeof value !== 'string'))
          throw Error('Invalid helper request.');
        requestId = request.id;
        importStarted = false; placedChannels = 0; totalChannels = 0; lastProgressTime = 0;
        const started = Date.now();
        let result;
        try {
          if (request.args[0] === '--capabilities') result = capabilities();
          else {
            try { result = await spot(request.args); }
            catch (error) {
              // Only inspection can be retried after a disconnected/stale PTSL
              // registration. A placement is never replayed automatically.
              if (!['--session', '--session-path'].includes(request.args[0])) throw error;
              resetConnection();
              result = await spot(request.args);
            }
          }
          result = {...result, retryable:result.retryable === true};
        } catch (error) { result = failure(error); }
        process.stdout.write(JSON.stringify({id:request.id, result, elapsedMs:Date.now()-started}) + '\n');
        requestId = undefined;
      }
    } finally { resetConnection(); }
  }
  serve().catch(error => { console.error(error.message); process.exitCode = 1; });
} else {
  spot().then(result => console.log(JSON.stringify({...result, retryable:result.retryable === true})))
    .catch(error => console.log(JSON.stringify(failure(error)))).finally(resetConnection);
}
