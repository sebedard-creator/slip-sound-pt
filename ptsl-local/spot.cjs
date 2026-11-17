const {execFileSync} = require('node:child_process');
function usesPTSL3() {
  if (process.env.SLIP_SOUND_PTSL3 === '1') return true;
  try {
    const version = execFileSync('/usr/libexec/PlistBuddy', [
      '-c', 'Print :CFBundleShortVersionString', '/Applications/Pro Tools.app/Contents/Info.plist'
    ], {encoding:'utf8', timeout:1000, stdio:['ignore','pipe','ignore']}).trim();
    return /^(?:20)?24\.3(?:\.|$)/.test(version);
  } catch {
    return false;
  }
}
const legacy = usesPTSL3();
const http2 = require('node:http2');
const server = http2.connect('http://127.0.0.1:31416');
server.on('error', () => {});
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
  const header = Buffer.concat([number(2, command), ...(legacy ? [number(3, 3)] : [number(3, 2026), number(5, 4)]), data(4, session)]);
  const payload = Buffer.concat([data(1, header), ...(body ? [data(2, JSON.stringify(body))] : [])]);
  const frame = Buffer.alloc(5);
  frame.writeUInt32BE(payload.length, 1);
  const request = server.request({':method':'POST', ':path':'/ptsl.PTSL/SendGrpcRequest', 'content-type':'application/grpc', te:'trailers'});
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
async function spot() {
  const [wav, sampleRate, bitDepth, channelCount, channelMask, expectedTarget] = process.argv.slice(2);
  const pathOnly = wav === '--session-path';
  const inspecting = pathOnly || wav === '--session';
  const format = {1:'TFormat_Mono', 2:'TFormat_Stereo', 6:'TFormat_5_1'}[channelCount];
  if (!inspecting && (!format || (channelCount === '6' && channelMask !== '63'))) {
    throw Error('Direct placement supports mono, stereo and standard interleaved 5.1 WAV.');
  }
  const expectedDepth = {16:'BDepth_16', 24:'BDepth_24', 32:'BDepth_32Float'}[bitDepth];
  if (!inspecting && !expectedDepth) throw Error('Choose a supported WAV bit depth.');
  if (legacy && !pathOnly) {
    throw Error('This version of Pro Tools cannot use direct Spot with Slip Sound. Export a WAV to the session Audio Files folder, then import it in Pro Tools.');
  }
  if (legacy) await call(13);
  const registration = await call(70, {company_name:'Slip Sound Local', application_name:'Slip Sound Spot'});
  session = registration.session_id;
  if (!session) throw Error('Could not connect to Pro Tools.');
  if (pathOnly) {
    const {session_path} = await call(43);
    return {sessionPath: session_path?.path};
  }
  async function target() {
    const {session_path} = await call(43);
    const {sample_rate} = await call(35);
    const {current_setting} = await call(36);
    const {in_time, out_time} = await call(131, {location_type:'TLType_Samples'});
    const {track_list} = await call(3);
    const selected = track_list.filter(track => track.track_attributes?.is_selected === 'TAState_SetExplicitly');
    if (!session_path?.path) throw Error('Open a saved Pro Tools session.');
    if (inspecting) {
      const track = selected.length === 1 && selected[0].type === 'TType_Audio' ? selected[0] : null;
      return {
        sessionPath: session_path.path,
        sampleRate: Number(sample_rate?.replace('SRate_', '')),
        bitDepth: {BDepth_16:16, BDepth_24:24, BDepth_32Float:32}[current_setting],
        name: track?.name ?? null,
        channels: {TFormat_Mono:1, TFormat_Stereo:2, TFormat_5_1:6}[track?.format] ?? null,
        position: /^\d+$/.test(in_time) && in_time === out_time ? in_time : null,
        token: JSON.stringify([session_path.path, track?.id, in_time, sample_rate, current_setting])
      };
    }
    if (sample_rate !== 'SRate_' + sampleRate || current_setting !== expectedDepth) {
      const rate = sample_rate?.replace('SRate_', '');
      const depth = current_setting?.replace('BDepth_', '').replace('Float', '-bit float');
      throw Error('Match the Pro Tools session format (' + rate + ' Hz, ' + depth + ').');
    }
    if (!/^\d+$/.test(in_time) || in_time !== out_time) throw Error('Place a single edit cursor in Pro Tools.');
    if (selected.length !== 1 || selected[0].type !== 'TType_Audio' || selected[0].format !== format || !selected[0].id) {
      const layout = {1:'mono', 2:'stereo', 6:'5.1'}[channelCount];
      const compatible = track_list.filter(track => track.type === 'TType_Audio' && track.format === format);
      const names = compatible.map(track => '“' + track.name + '”').join(', ');
      throw Error('Select one ' + layout + ' audio track by clicking its name in Pro Tools.' +
        (names ? ' Compatible tracks: ' + names + '.' : ' Create a ' + layout + ' audio track first.'));
    }
    return {position:in_time, track:selected[0].id, name:selected[0].name, path:session_path.path,
      token:JSON.stringify([session_path.path, selected[0].id, in_time, sample_rate, current_setting])};
  }
  const before = await target();
  if (inspecting) return {target:before};
  if (wav === '--check-target') return {message:before.name};
  if (expectedTarget && expectedTarget !== before.token) {
    throw Error('The Pro Tools target changed. Refresh the target before placing.');
  }
  importStarted = true;
  const imported = await call(123, {file_list:[wav], audio_operations:'AOperations_CopyAudio'});
  const files = imported.file_list?.flatMap(entry => entry.destination_file_list || []) || [];
  const clips = files.flatMap(file => file.clip_id_list || []);
  if (imported.failure_list?.length || !files.length || clips.length !== Number(channelCount) ||
      clips.some(id => !id) || new Set(clips).size !== clips.length) {
    throw Error('Pro Tools did not return the expected clip IDs for the imported WAV.');
  }
  if (expectedTarget) {
    const { realpathSync } = require('node:fs');
    const source = realpathSync(wav);
    if (files.some(file => !file.file_path || realpathSync(file.file_path) === source)) {
      throw Error('Pro Tools did not confirm an independent audio copy.');
    }
  }
  const current = await target();
  if (current.token !== before.token) {
    throw Error('The Pro Tools target changed during import.');
  }
  await call(124, {
    src_clips:clips, dst_track_id:before.track,
    dst_location_data:{location_type:'SLType_Start', location:{time_type:'TLType_Samples', location:before.position}}
  });
  return {message:'Placed on ' + before.name + ' at sample ' + before.position + '.'};
}
spot().then(result => {
  console.log(JSON.stringify({...result, retryable:false}));
}).catch(error => {
  const suffix = importStarted ? ' Check the Pro Tools Clip List and timeline before preparing another transfer.' : '';
  console.log(JSON.stringify({error:error.message + suffix, retryable:!importStarted}));
}).finally(() => server.destroy());
