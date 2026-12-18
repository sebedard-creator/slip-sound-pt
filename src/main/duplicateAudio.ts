import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { audioFileKey, audioInputs, splitAudioSource, type SplitAudioSource } from './audioSource'
import { getSoundByPath } from './db'
import { sourceIdentity, sameSourceIdentity } from './indexer'
import type { OpenCatalog } from './catalogs'

export interface DuplicateSource {
  id: number
  path: string
  paths: string[]
  versions: string[]
  stamp: string
  modifiedNs: bigint
  split?: SplitAudioSource
}
export interface ExactAudio {
  key: string
  sampleRate: number
  channels: number
  frames: number
}

export async function duplicateSource(catalog: OpenCatalog, id: number): Promise<DuplicateSource> {
  const row = catalog.db
    .prepare(
      `SELECT id,path FROM sounds s WHERE id=? AND coalesce(missing,0)=0
    AND NOT EXISTS(SELECT 1 FROM sound_members m WHERE m.path=s.path)`
    )
    .get(id) as { id: number; path: string } | undefined
  if (!row || !getSoundByPath(catalog.db, row.path))
    throw new Error('The selected sound is no longer available in this library.')
  const root = await realpath(catalog.source.folder)
  if (!sameSourceIdentity((await sourceIdentity(root)).key, catalog.source.identity))
    throw new Error('The library drive changed. Reconnect the original drive.')
  const split = await splitAudioSource(row.path)
  if (!split && /\.(?:L|R|C|LFE|Ls|Rs)\.(?:wav|bwf)$/i.test(row.path))
    throw new Error(
      'This potential split-channel file is not a complete indexed set. Update Library or repair its channels first.'
    )
  const indexed = catalog.db
    .prepare('SELECT version FROM sound_groups WHERE primary_path=?')
    .get(row.path)
  if (
    !!indexed !== !!split ||
    (split && (split.primary !== row.path || split.version !== indexed?.version))
  )
    throw new Error(
      'The split source changed or is incomplete. Update Library before scanning duplicates.'
    )
  const paths = split?.paths ?? [row.path],
    versions: string[] = []
  let modifiedNs: bigint | undefined
  for (const path of paths) {
    const target = await realpath(path),
      within = relative(root, target),
      info = await lstat(path, { bigint: true })
    if (
      !within ||
      within === '..' ||
      within.startsWith('..' + sep) ||
      isAbsolute(within) ||
      !info.isFile() ||
      info.isSymbolicLink() ||
      !catalog.db.prepare('SELECT id FROM sounds WHERE path=?').get(path)
    )
      throw new Error('Duplicate operations require regular indexed files inside this library.')
    versions.push(`${target}:${info.dev}:${audioFileKey(info)}`)
    if (modifiedNs === undefined || info.mtimeNs > modifiedNs) modifiedNs = info.mtimeNs
  }
  return {
    ...row,
    paths,
    versions,
    split,
    modifiedNs: modifiedNs!,
    stamp: createHash('sha256').update(JSON.stringify(versions)).digest('hex')
  }
}

// Decode every sample to float64 without resampling, gain, normalization or
// float32 intermediates. In split sets, convert each input before joining.
function mapping(source: DuplicateSource): string[] {
  // The WAV muxer rejects multiple audio streams rather than silently ignoring
  // extra audio programs in a container and declaring only its first duplicate.
  if (!source.split) return ['-map', '0:a']
  const channels = source.paths.length,
    labels = channels === 6 ? ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'] : ['FL', 'FR']
  const graph =
    source.paths.map((_, i) => `[${i}:a:0]aformat=sample_fmts=dbl[a${i}]`).join(';') +
    ';' +
    source.paths.map((_, i) => `[a${i}]`).join('') +
    `join=inputs=${channels}:channel_layout=${channels === 6 ? '5.1' : 'stereo'}:map=` +
    labels.map((label, i) => `${i}.0-${label}`).join('|') +
    '[audio]'
  return ['-filter_complex', graph, '-map', '[audio]']
}

export async function* decodedAudio(
  bin: string,
  source: DuplicateSource,
  signal: AbortSignal
): AsyncGenerator<Buffer> {
  signal.throwIfAborted()
  const child = spawn(
    bin,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-err_detect',
      'explode',
      '-protocol_whitelist',
      'file,pipe',
      '-filter_threads',
      '1',
      '-filter_complex_threads',
      '1',
      ...audioInputs(source.path, source.split),
      ...mapping(source),
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-threads',
      '1',
      '-c:a',
      'pcm_f64le',
      '-f',
      'wav',
      'pipe:1'
    ],
    { windowsHide: true }
  )
  let stderr = '',
    failure: Error | undefined,
    ended = false
  const closed = new Promise<number | null>((resolve) => {
    child.on('error', (error) => {
      failure = error
    })
    child.on('close', (code) => {
      ended = true
      resolve(code)
    })
  })
  const abort = (): void => {
    child.kill()
  }
  const timer = setTimeout(() => {
    failure = new Error('Full audio comparison decoder stalled.')
    child.kill()
  }, 30000)
  child.stderr.on('data', (part) => {
    stderr = (stderr + part.toString()).slice(-3000)
  })
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  let header = Buffer.alloc(0),
    data = false,
    format = false
  try {
    for await (const chunk of child.stdout) {
      timer.refresh()
      signal.throwIfAborted()
      if (data) {
        yield chunk as Buffer
        continue
      }
      header = Buffer.concat([header, chunk])
      if (header.length < 12) continue
      if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE')
        throw new Error('Invalid decoded audio header.')
      let offset = 12
      while (offset + 8 <= header.length) {
        const type = header.toString('ascii', offset, offset + 4),
          bytes = header.readUInt32LE(offset + 4),
          body = offset + 8
        if (type === 'data') {
          if (!format) throw new Error('Missing decoded audio format.')
          data = true
          yield header.subarray(0, body) // The first buffer is the canonical format header.
          if (header.length > body) yield header.subarray(body)
          break
        }
        if (body + bytes > header.length) break
        if (type === 'fmt ') {
          if (bytes < 16 || header.readUInt16LE(body + 14) !== 64)
            throw new Error('The decoder did not preserve float64 samples.')
          format = true
        }
        offset = body + bytes + (bytes % 2)
      }
      if (!data && header.length > 65536) throw new Error('Decoded audio header is too large.')
    }
    const code = await closed
    signal.throwIfAborted()
    if (failure || code !== 0 || !data)
      throw failure ?? new Error(stderr || 'Full audio decoding failed.')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    if (!ended) child.kill()
    await closed
  }
}

function decodedFormat(header: Buffer): { sampleRate: number; channels: number } {
  for (let offset = 12; offset + 24 <= header.length;) {
    const size = header.readUInt32LE(offset + 4),
      body = offset + 8
    if (header.toString('ascii', offset, offset + 4) === 'fmt ') {
      const channels = header.readUInt16LE(body + 2),
        sampleRate = header.readUInt32LE(body + 4)
      if (channels < 1 || channels > 32 || sampleRate < 1000 || sampleRate > 768000) break
      return { channels, sampleRate }
    }
    offset = body + size + (size % 2)
  }
  throw new Error('Unsupported decoded audio format.')
}

export async function exactAudio(
  bin: string,
  source: DuplicateSource,
  signal: AbortSignal
): Promise<ExactAudio> {
  const hash = createHash('sha256'),
    stream = decodedAudio(bin, source, signal)
  try {
    const first = await stream.next()
    if (first.done) throw new Error('No decoded audio.')
    const format = decodedFormat(first.value)
    let bytes = 0,
      carry = Buffer.alloc(0)
    for await (const part of stream) {
      bytes += part.length
      hash.update(part)
      const samples = carry.length ? Buffer.concat([carry, part]) : part,
        usable = samples.length - (samples.length % 8)
      for (let i = 0; i < usable; i += 8)
        if ((samples.readUInt32LE(i + 4) & 0x7ff00000) === 0x7ff00000)
          throw new Error('Non-finite audio samples cannot be verified as duplicates.')
      carry = Buffer.from(samples.subarray(usable))
    }
    const frames = bytes / (8 * format.channels)
    if (!Number.isSafeInteger(frames) || frames <= 0)
      throw new Error('Incomplete or empty decoded audio.')
    return {
      ...format,
      frames,
      key: createHash('sha256')
        .update(
          `float64-v1:${format.sampleRate}:${format.channels}:${frames}:${hash.digest('hex')}`
        )
        .digest('hex')
    }
  } finally {
    await stream.return(undefined)
  }
}

// Final destructive verification compares full decoded bytes, not only hashes.
export async function identicalAudio(
  bin: string,
  a: DuplicateSource,
  b: DuplicateSource,
  signal: AbortSignal
): Promise<boolean> {
  const left = decodedAudio(bin, a, signal),
    right = decodedAudio(bin, b, signal)
  try {
    const [lh, rh] = await Promise.all([left.next(), right.next()])
    if (
      lh.done ||
      rh.done ||
      JSON.stringify(decodedFormat(lh.value)) !== JSON.stringify(decodedFormat(rh.value))
    )
      return false
    let l = await left.next(),
      r = await right.next(),
      lo = 0,
      ro = 0
    while (!l.done && !r.done) {
      const length = Math.min(l.value.length - lo, r.value.length - ro)
      if (!l.value.subarray(lo, lo + length).equals(r.value.subarray(ro, ro + length))) return false
      lo += length
      ro += length
      if (lo === l.value.length) {
        l = await left.next()
        lo = 0
      }
      if (ro === r.value.length) {
        r = await right.next()
        ro = 0
      }
    }
    return l.done === r.done
  } finally {
    await Promise.all([left.return(undefined), right.return(undefined)])
  }
}
