import { audioInputs, audioMapping, audioSourceVersion, splitAudioSource } from './audioSource'
import { spawn } from 'node:child_process'
import { getFfmpegPath } from './export'
import {
  MAX_PREVIEW_BYTES,
  MAX_PREVIEW_SECONDS,
  PREVIEW_HEADER_BYTES,
  type PreviewAudioInfo,
  type PreviewOnset
} from '../shared/previewAudio'

const metadataCache = new Map<string, PreviewAudioInfo>()
const onsetCache = new Map<string, PreviewOnset>()

function decode(
  bin: string,
  args: string[],
  maxBytes: number,
  signal?: AbortSignal,
  consume?: (chunk: Buffer) => boolean
): Promise<{ stdout: Buffer; stderr: string }> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args)
    const chunks: Buffer[] = []
    let bytes = 0
    let stderr = ''
    let failure: Error | undefined
    let stopped = false
    const cancel = () => child.kill()
    const timer = setTimeout(() => {
      failure = new Error('Audio preview decoder timed out')
      child.kill()
    }, 30000)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    child.on('error', (error) => {
      failure = error
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped || failure) return
      if (consume) {
        // A long valid silence scan may run beyond 30 seconds; only a stalled decoder times out.
        timer.refresh()
        try {
          if (consume(chunk)) {
            stopped = true
            child.kill()
          }
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
          child.kill()
        }
        return
      }
      bytes += chunk.length
      if (bytes > maxBytes) {
        failure = new Error('Audio preview exceeds its memory limit')
        child.kill()
      } else chunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-256 * 1024)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      if (signal?.aborted) return reject(signal.reason)
      if (failure || (code !== 0 && !stopped))
        return reject(failure ?? new Error(stderr.trim() || 'Audio preview decoding failed'))
      resolve({ stdout: Buffer.concat(chunks), stderr })
    })
  })
}

async function fileVersion(path: string): Promise<string> {
  return audioSourceVersion(path)
}

function decodedFormat(header: Buffer): { channels: number; sampleRate: number } {
  if (
    !['RIFF', 'RF64'].includes(header.toString('ascii', 0, 4)) ||
    header.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Invalid preview audio header')
  }
  for (let position = 12; position + 8 <= header.length;) {
    const size = header.readUInt32LE(position + 4)
    const body = position + 8
    if (
      header.toString('ascii', position, position + 4) === 'fmt ' &&
      size >= 16 &&
      body + 16 <= header.length
    ) {
      const channels = header.readUInt16LE(body + 2)
      const sampleRate = header.readUInt32LE(body + 4)
      if (channels < 1 || channels > 32 || sampleRate < 1000 || sampleRate > 768000) break
      return { channels, sampleRate }
    }
    position = body + size + (size % 2)
  }
  throw new Error('Unsupported preview channel count or sample rate')
}

export async function previewInfo(path: string, signal?: AbortSignal): Promise<PreviewAudioInfo> {
  signal?.throwIfAborted()
  const version = await fileVersion(path)
  const cached = metadataCache.get(path)
  if (cached?.version === version) return cached
  const bin = getFfmpegPath()
  if (!bin) throw new Error('FFmpeg is unavailable')
  const source = await splitAudioSource(path)
  // Probe only the decoder format. Never read/decode the complete source for autoplay.
  const { stdout, stderr } = await decode(
    bin,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'info',
      '-protocol_whitelist',
      'file,pipe',
      '-probesize',
      '262144',
      '-analyzeduration',
      '1000000',
      ...audioInputs(path, source),
      ...audioMapping(source),
      '-t',
      '0',
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-c:a',
      'pcm_f32le',
      '-f',
      'wav',
      'pipe:1'
    ],
    65536,
    signal
  )
  signal?.throwIfAborted()
  if (version !== (await fileVersion(path)))
    throw new Error('Audio changed while reading its format')
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  const duration = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null
  const info = { ...decodedFormat(stdout), duration, version }
  metadataCache.delete(path)
  metadataCache.set(path, info)
  if (metadataCache.size > 32) metadataCache.delete(metadataCache.keys().next().value!)
  return info
}

async function previewOnset(
  path: string,
  info: PreviewAudioInfo,
  start: number,
  signal?: AbortSignal
): Promise<PreviewOnset> {
  signal?.throwIfAborted()
  const key = JSON.stringify([path, info.version, start])
  const cached = onsetCache.get(key)
  if (cached) return cached
  const bin = getFfmpegPath()
  if (!bin) throw new Error('FFmpeg is unavailable')
  const source = await splitAudioSource(path)
  let frames = 0
  const startFrame = Math.round(start * info.sampleRate)
  let carry = Buffer.alloc(0)
  let position: number | null = null
  const frameBytes = info.channels * 4
  await decode(
    bin,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      ...audioInputs(path, source, start),
      ...audioMapping(source),
      '-vn',
      '-sn',
      '-dn',
      '-map_metadata',
      '-1',
      '-c:a',
      'pcm_f32le',
      '-f',
      'f32le',
      'pipe:1'
    ],
    0,
    signal,
    (chunk) => {
      const bytes = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = bytes.length - (bytes.length % frameBytes)
      const aligned = new Uint8Array(usable)
      aligned.set(bytes.subarray(0, usable))
      const samples = new Float32Array(aligned.buffer)
      for (let i = 0; i < samples.length; i++) {
        if (samples[i] !== 0 && Number.isFinite(samples[i])) {
          frames += Math.floor(i / info.channels)
          position = (startFrame + frames) / info.sampleRate
          return true
        }
      }
      frames += usable / frameBytes
      carry = Buffer.from(bytes.subarray(usable))
      return false
    }
  )
  signal?.throwIfAborted()
  if (position === null && carry.length) throw new Error('Incomplete audio preview frame')
  if (info.version !== (await fileVersion(path)))
    throw new Error('Audio changed while finding its start')
  const result: PreviewOnset = {
    position,
    end: (startFrame + frames + Number(position !== null)) / info.sampleRate
  }
  onsetCache.set(key, result)
  if (onsetCache.size > 32) onsetCache.delete(onsetCache.keys().next().value!)
  return result
}

export async function servePreviewAudio(
  path: string,
  query: URLSearchParams,
  requestHeaders: Headers,
  rendererOrigin: string,
  signal?: AbortSignal
): Promise<Response> {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
  if (requestHeaders.get('origin') === rendererOrigin) {
    headers['Access-Control-Allow-Origin'] = rendererOrigin
    headers.Vary = 'Origin'
  }
  try {
    const info = await previewInfo(path, signal)
    if (query.get('preview') === 'info') {
      return new Response(JSON.stringify(info), {
        headers: { ...headers, 'Content-Type': 'application/json' }
      })
    }
    const mode = query.get('preview')
    if (mode !== 'chunk' && mode !== 'onset')
      return new Response('Invalid preview request', { status: 400, headers })
    if (query.get('version') !== info.version)
      return new Response('Audio changed. Select it again.', { status: 409, headers })
    const start = Number(query.get('start'))
    if (mode === 'onset') {
      if (
        !query.has('start') ||
        !Number.isFinite(start) ||
        start < 0 ||
        !Number.isSafeInteger(Math.round(start * info.sampleRate))
      ) {
        return new Response('Invalid preview bounds', { status: 400, headers })
      }
      const result = await previewOnset(
        path,
        info,
        Math.round(start * info.sampleRate) / info.sampleRate,
        signal
      )
      return new Response(JSON.stringify(result), {
        headers: { ...headers, 'Content-Type': 'application/json' }
      })
    }
    const seconds = Number(query.get('seconds'))
    const rate = Number(query.get('rate'))
    if (
      !query.has('start') ||
      !query.has('seconds') ||
      !query.has('rate') ||
      !Number.isFinite(start) ||
      start < 0 ||
      !Number.isFinite(seconds) ||
      seconds <= 0 ||
      seconds > MAX_PREVIEW_SECONDS + 1e-9 ||
      !Number.isInteger(rate) ||
      rate < 8000 ||
      rate > 384000 ||
      !Number.isSafeInteger(Math.round(start * rate))
    ) {
      return new Response('Invalid preview bounds', { status: 400, headers })
    }
    const frames = Math.round(seconds * rate)
    if (frames < 1 || frames * info.channels * 4 > MAX_PREVIEW_BYTES)
      return new Response('Preview window exceeds its limit', { status: 400, headers })
    const snappedStart = Math.round(start * rate) / rate
    const bin = getFfmpegPath()
    if (!bin) throw new Error('FFmpeg is unavailable')
    const source = await splitAudioSource(path)
    // Input-side accurate seeking avoids decoding all preceding minutes. Padding is trimmed by the player.
    const { stdout } = await decode(
      bin,
      [
        '-hide_banner',
        '-nostdin',
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        ...audioInputs(path, source, snappedStart),
        '-vn',
        '-sn',
        '-dn',
        ...audioMapping(source, [`aresample=${rate},atrim=end_sample=${frames}`]),
        '-map_metadata',
        '-1',
        '-c:a',
        'pcm_f32le',
        '-f',
        'f32le',
        'pipe:1'
      ],
      frames * info.channels * 4,
      signal
    )
    signal?.throwIfAborted()
    if (info.version !== (await fileVersion(path)))
      return new Response('Audio changed. Select it again.', { status: 409, headers })
    if (stdout.length % (info.channels * 4) || stdout.length > frames * info.channels * 4)
      throw new Error('Invalid preview audio frame count')
    const count = stdout.length / (info.channels * 4)
    const header = Buffer.alloc(PREVIEW_HEADER_BYTES)
    header.write('PCM1')
    header.writeUInt16LE(info.channels, 4)
    header.writeUInt16LE(count < frames ? 1 : 0, 6)
    header.writeUInt32LE(rate, 8)
    header.writeUInt32LE(count, 12)
    header.writeDoubleLE(snappedStart, 16)
    return new Response(Buffer.concat([header, stdout]), {
      headers: { ...headers, 'Content-Type': 'application/octet-stream' }
    })
  } catch (error) {
    if (signal?.aborted) return new Response(null, { status: 408, headers })
    const message = error instanceof Error ? error.message : String(error)
    return new Response(message, { status: 422, headers })
  }
}
