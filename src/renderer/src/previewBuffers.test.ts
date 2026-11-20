import { afterEach, expect, it, vi } from 'vitest'
import { fetchPreviewOnset, fetchPreviewWindow } from './previewBuffers'

afterEach(() => vi.unstubAllGlobals())
const info = { channels: 9, sampleRate: 48000, duration: 100, version: 'a'.repeat(64) }

it('validates and requests a native-rate onset with foreground priority and the current source version', async () => {
  vi.stubGlobal('window', { location: { href: 'http://preview.test/' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ position: 12, end: 12 + 1 / 48000 }))
  )
  expect(
    await fetchPreviewOnset('audio.wav', info, 4 + 0.1 / 48000, new AbortController().signal)
  ).toEqual({ position: 12, end: 12 + 1 / 48000 })
  const url = new URL(String(vi.mocked(fetch).mock.calls[0][0]))
  expect(Object.fromEntries(url.searchParams)).toEqual({
    preview: 'onset',
    version: info.version,
    start: '4',
    priority: '1'
  })
})

it.each([
  null,
  {},
  { position: -1, end: 20 },
  { position: 20, end: 12 },
  { position: 12, end: '20' },
  { position: null, end: -1 }
])('rejects an invalid onset response: %j', async (response) => {
  vi.stubGlobal('window', { location: { href: 'http://preview.test/' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(response))
  )
  await expect(
    fetchPreviewOnset('audio.wav', info, 4, new AbortController().signal)
  ).rejects.toThrow('Invalid audio preview start')
})
function packet(): ArrayBuffer {
  const bytes = new ArrayBuffer(24 + 3 * 9 * 4)
  const view = new DataView(bytes)
  view.setUint32(0, 0x50434d31, false)
  view.setUint16(4, 9, true)
  view.setUint16(6, 1, true)
  view.setUint32(8, 48000, true)
  view.setUint32(12, 3, true)
  view.setFloat64(16, 8, true)
  for (let frame = 0; frame < 3; frame++)
    for (let channel = 0; channel < 9; channel++) {
      view.setFloat32(24 + (frame * 9 + channel) * 4, (frame - 1) * (channel + 1) * 0.0001, true)
    }
  return bytes
}
function setup(bytes: ArrayBuffer) {
  vi.stubGlobal('window', { location: { href: 'http://preview.test/' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(bytes))
  )
  const createBuffer = vi.fn((channels: number, frames: number, sampleRate: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(frames))
    return {
      numberOfChannels: channels,
      sampleRate,
      length: frames,
      duration: frames / sampleRate,
      getChannelData: (channel: number) => data[channel]
    }
  })
  return { sampleRate: 48000, createBuffer } as unknown as AudioContext
}

it('deinterleaves every source channel without normalization or loss of quiet amplitudes', async () => {
  const context = setup(packet())
  const window = await fetchPreviewWindow(
    'audio.wav',
    info,
    context,
    8,
    0.01,
    new AbortController().signal,
    true
  )
  expect(window.eof).toBe(true)
  expect(window.start).toBe(8)
  expect(window.buffer!.numberOfChannels).toBe(9)
  for (let channel = 0; channel < 9; channel++) {
    expect(window.buffer!.getChannelData(channel)[0]).toBeCloseTo(-(channel + 1) * 0.0001, 8)
    expect(window.buffer!.getChannelData(channel)[1]).toBe(0)
    expect(window.buffer!.getChannelData(channel)[2]).toBeCloseTo((channel + 1) * 0.0001, 8)
  }
})

it.each(['magic', 'channels', 'rate', 'frames', 'start'] as const)(
  'rejects a malformed %s before allocating an audio buffer',
  async (field) => {
    const bytes = packet(),
      view = new DataView(bytes)
    if (field === 'magic') view.setUint32(0, 0, false)
    if (field === 'channels') view.setUint16(4, 2, true)
    if (field === 'rate') view.setUint32(8, 44100, true)
    if (field === 'frames') view.setUint32(12, 500000, true)
    if (field === 'start') view.setFloat64(16, NaN, true)
    const context = setup(bytes)
    await expect(
      fetchPreviewWindow('audio.wav', info, context, 8, 0.01, new AbortController().signal, false)
    ).rejects.toThrow('Invalid audio preview frames')
    expect(context.createBuffer).not.toHaveBeenCalled()
  }
)
