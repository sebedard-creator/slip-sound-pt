import {
  MAX_PREVIEW_BYTES,
  PREVIEW_HEADER_BYTES,
  type PreviewAudioInfo,
  type PreviewOnset
} from '../../shared/previewAudio'

export interface PreviewWindow {
  start: number
  end: number
  eof: boolean
  buffer?: AudioBuffer
}

async function responseFor(url: URL, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url.toString(), { signal })
  if (!response.ok)
    throw new Error(
      (await response.text()).slice(0, 1000) || `Audio load failed (${response.status})`
    )
  signal.throwIfAborted()
  return response
}

export async function fetchPreviewOnset(
  source: string,
  info: PreviewAudioInfo,
  start: number,
  signal: AbortSignal
): Promise<PreviewOnset> {
  start = Math.round(start * info.sampleRate) / info.sampleRate
  const url = new URL(source, window.location.href)
  for (const [key, value] of Object.entries({
    preview: 'onset',
    version: info.version,
    start: String(start),
    priority: '1'
  })) {
    url.searchParams.set(key, value)
  }
  const result: PreviewOnset = await (await responseFor(url, signal)).json()
  signal.throwIfAborted()
  if (
    !result ||
    !Number.isFinite(result.end) ||
    result.end < start ||
    !Number.isSafeInteger(Math.round(result.end * info.sampleRate)) ||
    (result.position !== null &&
      (!Number.isFinite(result.position) ||
        result.position < start ||
        result.position >= result.end))
  ) {
    throw new Error('Invalid audio preview start')
  }
  return result
}

export async function fetchPreviewInfo(
  source: string,
  signal: AbortSignal
): Promise<PreviewAudioInfo> {
  const url = new URL(source, window.location.href)
  url.searchParams.set('preview', 'info')
  const info: PreviewAudioInfo = await (await responseFor(url, signal)).json()
  signal.throwIfAborted()
  if (
    !Number.isInteger(info.channels) ||
    info.channels < 1 ||
    info.channels > 32 ||
    !Number.isInteger(info.sampleRate) ||
    info.sampleRate <= 0 ||
    !/^[a-f0-9]{64}$/.test(info.version) ||
    (info.duration !== null && (!Number.isFinite(info.duration) || info.duration < 0))
  )
    throw new Error('Invalid audio preview format')
  return info
}

export async function fetchPreviewWindow(
  source: string,
  info: PreviewAudioInfo,
  context: AudioContext,
  start: number,
  seconds: number,
  signal: AbortSignal,
  priority: boolean
): Promise<PreviewWindow> {
  const url = new URL(source, window.location.href)
  for (const [key, value] of Object.entries({
    preview: 'chunk',
    version: info.version,
    start: String(start),
    seconds: String(seconds),
    rate: String(context.sampleRate),
    priority: priority ? '1' : '0'
  }))
    url.searchParams.set(key, value)
  const bytes = await (await responseFor(url, signal)).arrayBuffer()
  signal.throwIfAborted()
  if (
    bytes.byteLength < PREVIEW_HEADER_BYTES ||
    bytes.byteLength > MAX_PREVIEW_BYTES + PREVIEW_HEADER_BYTES
  )
    throw new Error('Invalid audio preview size')
  const header = new DataView(bytes)
  const channels = header.getUint16(4, true)
  const rate = header.getUint32(8, true)
  const frames = header.getUint32(12, true)
  const actualStart = header.getFloat64(16, true)
  const flags = header.getUint16(6, true)
  if (
    header.getUint32(0, false) !== 0x50434d31 ||
    channels !== info.channels ||
    rate !== context.sampleRate ||
    flags > 1 ||
    bytes.byteLength !== PREVIEW_HEADER_BYTES + frames * channels * 4 ||
    !Number.isFinite(actualStart) ||
    Math.abs(actualStart - start) > 1 / rate ||
    frames > Math.round(seconds * rate)
  ) {
    throw new Error('Invalid audio preview frames')
  }
  const buffer = frames ? context.createBuffer(channels, frames, rate) : undefined
  if (buffer) {
    const samples = new Float32Array(bytes, PREVIEW_HEADER_BYTES)
    for (let channel = 0; channel < channels; channel++) {
      const output = buffer.getChannelData(channel)
      for (let frame = 0; frame < frames; frame++) {
        const value = samples[frame * channels + channel]
        output[frame] = Number.isFinite(value) ? value : 0
      }
    }
  }
  return { start: actualStart, end: actualStart + frames / rate, eof: flags === 1, buffer }
}
