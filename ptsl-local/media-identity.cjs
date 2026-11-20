const {createHash, randomUUID} = require('node:crypto');
const {constants} = require('node:fs');
const {copyFile, open, stat, unlink} = require('node:fs/promises');
const {basename, join} = require('node:path');

function unchanged(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

async function readAt(file, position, length, signal) {
  const buffer = Buffer.alloc(length);
  let used = 0;
  while (used < length) {
    signal?.throwIfAborted();
    const {bytesRead} = await file.read(buffer, used, length - used, position + used);
    if (!bytesRead) throw Error('Incomplete WAV metadata.');
    used += bytesRead;
  }
  return buffer;
}

async function waveSizePatch(file, size, originalBytes, signal) {
  if (size <= originalBytes || originalBytes < 44) return;
  const header = await readAt(file, 0, 12, signal);
  if (header.toString('ascii', 8) !== 'WAVE') return;
  if (header.toString('ascii', 0, 4) === 'RIFF' && size - 8 <= 0xffffffff &&
      header.readUInt32LE(4) === size - 8) {
    const bytes = Buffer.alloc(4); bytes.writeUInt32LE(originalBytes - 8);
    return {offset:4, bytes};
  }
  if (header.toString('ascii', 0, 4) === 'RF64' && header.readUInt32LE(4) === 0xffffffff) {
    const ds64 = await readAt(file, 12, 36, signal);
    if (ds64.toString('ascii', 0, 4) !== 'ds64' || ds64.readUInt32LE(4) < 28 ||
        ds64.readBigUInt64LE(8) !== BigInt(size - 8)) return;
    const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(originalBytes - 8));
    return {offset:20, bytes, dataBytes:ds64.readBigUInt64LE(16)};
  }
}

async function verifyWaveAppend(file, originalBytes, size, patch, signal) {
  let position = 12, chunks = 0, formats = 0, audio = 0, broadcast = false;
  const avidMetadata = new Set(['bext', 'umid', 'minf', 'regn', 'DGDA']);
  while (position < size) {
    signal?.throwIfAborted();
    if (++chunks > 4096 || position + 8 > size) throw Error('Invalid WAV chunk bounds.');
    const header = await readAt(file, position, 8, signal);
    const id = header.toString('ascii', 0, 4);
    let bytes = BigInt(header.readUInt32LE(4));
    if (id === 'data' && bytes === 0xffffffffn && patch.dataBytes !== undefined) bytes = patch.dataBytes;
    const next = BigInt(position) + 8n + bytes + (bytes % 2n);
    const limit = position < originalBytes ? originalBytes : size;
    if (next > BigInt(limit)) throw Error('WAV chunks cross the verified media boundary.');
    if (position < originalBytes) {
      if (id === 'fmt ') formats++;
      if (id === 'data') audio++;
      if (id === 'bext') broadcast = true;
    } else if (!avidMetadata.has(id) || (id === 'bext' && broadcast)) {
      // Appended audio/format chunks and ambiguous duplicate BWF placement are not metadata-only changes.
      throw Error('Unrecognized or conflicting metadata after the verified WAV.');
    }
    position = Number(next);
  }
  if (position !== size || formats !== 1 || audio !== 1) throw Error('Invalid verified WAV structure.');
}

async function fingerprint(path, options, originalWave) {
  options.signal?.throwIfAborted();
  const file = await open(path, 'r');
  try {
    const before = await file.stat({bigint:true});
    if (!before.isFile() || before.size > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid media file.');
    const hash = createHash('sha256');
    const patch = originalWave ? await waveSizePatch(file, Number(before.size), originalWave.bytes, options.signal) : undefined;
    const originalHash = patch ? createHash('sha256') : undefined;
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes = 0;
    options.onProgress?.(0, Number(before.size));
    for (;;) {
      options.signal?.throwIfAborted();
      const {bytesRead} = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      if (originalHash && bytes < originalWave.bytes) {
        const count = Math.min(bytesRead, originalWave.bytes - bytes);
        const start = Math.max(bytes, patch.offset), end = Math.min(bytes + count, patch.offset + patch.bytes.length);
        const saved = start < end ? Buffer.from(buffer.subarray(start - bytes, end - bytes)) : undefined;
        if (saved) buffer.set(patch.bytes.subarray(start - patch.offset, end - patch.offset), start - bytes);
        originalHash.update(buffer.subarray(0, count));
        if (saved) buffer.set(saved, start - bytes);
      }
      bytes += bytesRead;
      options.onProgress?.(bytes, Number(before.size));
    }
    options.signal?.throwIfAborted();
    const identity = {bytes, sha256:hash.digest('hex')};
    if (originalWave && (bytes !== originalWave.bytes || identity.sha256 !== originalWave.sha256)) {
      if (!originalHash || originalHash.digest('hex') !== originalWave.sha256)
        throw Error('The original rendered WAV bytes do not match.');
      await verifyWaveAppend(file, originalWave.bytes, bytes, patch, options.signal);
    }
    const after = await file.stat({bigint:true});
    const current = await stat(path, {bigint:true});
    if (!unchanged(before, after) || !unchanged(before, current) || BigInt(bytes) !== before.size) {
      throw Error('Media changed during content verification.');
    }
    return identity;
  } finally { await file.close(); }
}

async function readMediaIdentity(path, options = {}) {
  return fingerprint(path, options);
}

function requireIdentity(expected) {
  if (!expected || !Number.isSafeInteger(expected.bytes) || expected.bytes < 0 || !/^[a-f0-9]{64}$/.test(expected.sha256 || ''))
    throw Error('The expected media fingerprint is missing.');
}

async function assertMediaIdentity(path, expected, options = {}) {
  try {
    requireIdentity(expected);
    const actual = await readMediaIdentity(path, options);
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) throw Error('The media content does not match.');
    return actual;
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    throw Object.assign(new Error('Media identity could not be verified. A fresh transfer is required.', {cause}),
      {code:'MEDIA_IDENTITY_UNVERIFIED'});
  }
}

// Pro Tools appends BWF/UMID/region metadata after import. Prove every original
// rendered byte still matches, restoring only the container's updated RIFF size.
// Return the CURRENT full-file fingerprint for strict verification at handoff.
async function assertImportedWaveIdentity(path, expected, options = {}) {
  try {
    requireIdentity(expected);
    return await fingerprint(path, options, expected);
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    throw Object.assign(new Error('Imported WAV identity could not be verified.', {cause}),
      {code:'MEDIA_IDENTITY_UNVERIFIED'});
  }
}

async function copyUniqueMedia(source, folder, expected) {
  await assertMediaIdentity(source, expected);
  const name = basename(source, '.wav');
  const suffix = name.match(/(?:\.L|\.R|_CH\d{2})$/)?.[0] || '';
  const stem = Array.from(suffix ? name.slice(0, -suffix.length) : name).slice(0, 48).join('');
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = randomUUID().replaceAll('-', '').slice(0, 12);
    // Preserve the allocated metadata and its 150-character budget; only replace the fixed-width ID.
    let filename = /_[a-f0-9]{12}(?=(?:\.L|\.R|_CH\d{2})?\.wav$)/i.test(basename(source))
      ? basename(source).replace(/_[a-f0-9]{12}(?=(?:\.L|\.R|_CH\d{2})?\.wav$)/i, '_' + id)
      : `${stem}_${id}${suffix}.wav`;
    while (Array.from(filename).length > 150 || Buffer.byteLength(filename.normalize('NFD')) > 255) {
      filename = Array.from(filename).slice(1).join('');
    }
    const path = join(folder, filename);
    try {
      await copyFile(source, path, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      await assertMediaIdentity(path, expected);
      const file = await open(path, 'r+');
      try { await file.sync(); } finally { await file.close(); }
      return {path, ...expected};
    } catch (error) {
      await unlink(path);
      throw error;
    }
  }
  throw Error('Could not reserve a unique session media filename.');
}

module.exports = {readMediaIdentity, assertMediaIdentity, assertImportedWaveIdentity, copyUniqueMedia};
