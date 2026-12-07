import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const userData = vi.hoisted(() => ({ folder: '' }))
vi.mock('electron', () => ({ app: { getPath: () => userData.folder } }))
const { PeakAccumulator, WaveformPeakStream, getWaveformPeaks, prepareWaveform, inputSampleRate, OVERVIEW_BUCKETS, PEAK_BUCKETS, suspendWaveformWork } = await import('./peaks')
const exportHelpers = await import('./export')

beforeEach(async () => { userData.folder = await realpath(await mkdtemp(join(tmpdir(), 'slip-peaks-test-'))) })
afterEach(async () => {
  vi.restoreAllMocks()
  expect(dirname(userData.folder)).toBe(await realpath(tmpdir()))
  expect(basename(userData.folder).startsWith('slip-peaks-test-')).toBe(true)
  await rm(userData.folder, { recursive: true, force: true })
})

function interleaved(
  frames: number,
  channels: number,
  at: (i: number, c: number) => number
): Buffer {
  const b = Buffer.alloc(frames * channels * 4)
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < channels; c++) b.writeFloatLE(at(i, c), (i * channels + c) * 4)
  return b
}

describe('PeakAccumulator', () => {
  it('keeps channels independent and survives chunks split mid-frame', () => {
    // Left quiet, right loud in the second half.
    const data = interleaved(4096, 2, (i, c) => (c === 1 && i >= 2048 ? -0.8 : 0.1))
    const acc = new PeakAccumulator(2)
    for (let o = 0; o < data.length; o += 1001) acc.push(data.subarray(o, o + 1001))
    const peaks = acc.finish(4)
    expect(acc.frames).toBe(4096)
    expect(Array.from(peaks[0]).map((v) => +v.toFixed(2))).toEqual([0.1, 0.1, 0.1, 0.1])
    expect(Array.from(peaks[1]).map((v) => +v.toFixed(2))).toEqual([0.1, 0.1, 0.8, 0.8])
  })

  it('keeps short transients visible before and after merging blocks', () => {
    const acc = new PeakAccumulator(1)
    const mergeAt = 65536 * 16
    acc.push(interleaved(mergeAt + 4096, 1, i => {
      if (i === 31) return 0.75
      if (i === mergeAt + 2000) return 0.5
      return 0
    }))
    const [peaks] = acc.finish()
    expect(peaks).toHaveLength(16000)
    expect(peaks[0]).toBe(0.75)
    expect(peaks.slice(-100)).toContain(0.5)
  })

  it('returns silence for empty input and handles fewer blocks than buckets', () => {
    expect(Array.from(new PeakAccumulator(1).finish(3)[0])).toEqual([0, 0, 0])
    const acc = new PeakAccumulator(1)
    acc.push(interleaved(300, 1, () => 0.5))
    expect(Array.from(acc.finish(4)[0])).toEqual([0.5, 0.5, 0.5, 0.5])
  })

  it('keeps channel transients separate when compacting a long recording', () => {
    const mergeAt = 65536 * 16
    const acc = new PeakAccumulator(2)
    acc.push(interleaved(mergeAt + 32, 2, (frame, channel) => {
      if (channel === 0 && frame === 31) return 0.75
      if (channel === 1 && frame === mergeAt + 8) return 0.5
      return 0
    }))
    const [left, right] = acc.finish()
    expect(left[0]).toBe(0.75)
    expect(right[0]).toBe(0)
    expect(left.slice(-100).every(value => value === 0)).toBe(true)
    expect(right.slice(-100)).toContain(0.5)
  })
})

describe('inputSampleRate', () => {
  it('reads the input stream rate, not the output one', () => {
    const stderr = [
      "Input #0, ogg, from 'a.ogg':",
      '  Stream #0:0: Audio: vorbis, 44100 Hz, stereo, fltp, 128 kb/s',
      'Output #0, f32le, to pipe:1:',
      '  Stream #0:0: Audio: pcm_f32le, 48000 Hz, stereo, flt'
    ].join('\n')
    expect(inputSampleRate(stderr)).toBe(44100)
    expect(inputSampleRate('nothing here')).toBeNull()
  })
})


function wave(channels: number, frames: number, at: (i: number, c: number) => number): Buffer {
  const data = interleaved(frames, channels, at)
  const head = Buffer.alloc(44)
  head.write('RIFF'); head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16)
  head.writeUInt16LE(3, 20); head.writeUInt16LE(channels, 22)
  head.writeUInt32LE(48000, 24); head.writeUInt32LE(48000 * channels * 4, 28)
  head.writeUInt16LE(channels * 4, 32); head.writeUInt16LE(32, 34)
  head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

describe('multichannel waveform streaming', () => {
  it('preserves eight independent channels while the header and frames arrive in small chunks', () => {
    const stream = new WaveformPeakStream()
    const bytes = wave(8, 129, (_, channel) => (channel + 1) / 10)
    for (let offset = 0; offset < bytes.length; offset += 7) stream.push(bytes.subarray(offset, offset + 7))
    expect(stream.sourceChannels).toBe(8)
    expect(stream.frames).toBe(129)
    const channels = stream.finish()
    expect(channels).toHaveLength(8)
    channels.forEach((peaks, index) => expect(peaks[0]).toBeCloseTo((index + 1) / 10, 6))
  })

  it('displays the first eight channels without mixing any extra source channels into them', () => {
    const stream = new WaveformPeakStream()
    stream.push(wave(9, 32, (_, channel) => channel === 8 ? 1 : 0))
    expect(stream.sourceChannels).toBe(9)
    expect(stream.finish()).toHaveLength(8)
    expect(stream.finish().every(channel => channel.every(value => value === 0))).toBe(true)
  })

  it('rejects malformed decoded headers and incomplete audio frames', () => {
    expect(() => new WaveformPeakStream().push(Buffer.from('not a wave header'))).toThrow('WAV header')
    const stream = new WaveformPeakStream()
    stream.push(wave(2, 1, () => 0.5).subarray(0, 45))
    expect(() => stream.finish()).toThrow('Incomplete audio frame')
  })
})

describe('multichannel waveform decoding and cache', () => {
  it.each(['prepare', 'preview'] as const)('resumes an interrupted %s decode after a transfer releases disk priority', async mode => {
    const source = join(userData.folder, 'priority.wav')
    await writeFile(source, wave(2, 32000, () => 0.2))
    const pending = mode === 'prepare' ? prepareWaveform(source, new AbortController().signal) : getWaveformPeaks(source)
    const resume = suspendWaveformWork()
    try { await new Promise<void>(resolve => setImmediate(resolve)) }
    finally { resume(); resume() }
    await pending
    expect((await getWaveformPeaks(source)).channels).toHaveLength(2)
  })

  it('stops catalog waveform preparation while waiting for transfer priority', async () => {
    const source = join(userData.folder, 'paused.wav')
    await writeFile(source, wave(1, 32, () => 0.2))
    const resume = suspendWaveformWork()
    const controller = new AbortController()
    const decoder = vi.spyOn(exportHelpers, 'getFfmpegPath')
    try {
      const pending = prepareWaveform(source, controller.signal)
      controller.abort()
      await pending
      expect(decoder).not.toHaveBeenCalled()
    } finally { resume() }
  })
  it.each([1, 2, 6, 8, 9])('decodes %i channels with the real FFmpeg and reuses the cache', async count => {
    const source = join(userData.folder, 'source.wav')
    await writeFile(source, wave(count, 1024, (_, channel) => (channel + 1) / 10))
    const result = await getWaveformPeaks(source)
    expect(result.sourceChannels).toBe(count)
    expect(result.channels).toHaveLength(Math.min(count, 8))
    expect(result.duration).toBeCloseTo(1024 / 48000, 6)
    result.channels.forEach((peaks, index) => expect(Math.abs(peaks[0] - (index + 1) / 10)).toBeLessThanOrEqual(0.002))
    vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    const cached = await getWaveformPeaks(source)
    expect(cached.channels.map(channel => Array.from(channel))).toEqual(result.channels.map(channel => Array.from(channel)))
    expect(cached.sourceChannels).toBe(count)
  })

  it('stores prepared waveforms in the same channel-aware format', async () => {
    const source = join(userData.folder, 'prepared.wav')
    await writeFile(source, wave(2, 1024, (_, channel) => channel === 0 ? 0.25 : -0.75))
    expect(await prepareWaveform(source, new AbortController().signal)).toBe('generated')
    vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    expect(await prepareWaveform(source, new AbortController().signal)).toBe('reused')
    const result = await getWaveformPeaks(source)
    expect(result.channels).toHaveLength(2)
    expect(result.channels[0][0]).toBeCloseTo(0.25, 2)
    expect(result.channels[1][0]).toBeCloseTo(0.75)
  })

  it('promotes a cached overview without decoding and regenerates a changed source', async () => {
    const source = join(userData.folder, 'updated.wav')
    await writeFile(source, wave(2, 1024, () => 0.2))
    await getWaveformPeaks(source)
    const decoder = vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    expect(await prepareWaveform(source, new AbortController().signal)).toBe('reused')
    expect(decoder).not.toHaveBeenCalled()
    decoder.mockRestore()
    // A different size invalidates the source cache key even on coarse timestamp filesystems.
    await writeFile(source, wave(2, 2048, () => 0.6))
    expect(await prepareWaveform(source, new AbortController().signal)).toBe('generated')
    expect((await getWaveformPeaks(source)).channels[0][0]).toBeCloseTo(0.6, 2)
  })

  it('regenerates an incompatible aggregate cache instead of showing a merged waveform', async () => {
    const source = join(userData.folder, 'cached.wav')
    await writeFile(source, wave(2, 1024, (_, channel) => channel === 0 ? 0.2 : 0.8))
    await getWaveformPeaks(source)
    const cache = join(userData.folder, 'cache', 'peaks')
    const [name] = await readdir(cache)
    await writeFile(join(cache, name), Buffer.alloc(12))
    const result = await getWaveformPeaks(source)
    expect(result.channels[0][0]).toBeCloseTo(0.2)
    expect(result.channels[1][0]).toBeCloseTo(0.8)
    expect((await readFile(join(cache, name))).toString('ascii', 0, 4)).toBe('WFP5')
  })

  it('stores a stereo overview in 2072 bytes without losing quiet transients or channel balance', async () => {
    const source = join(userData.folder, 'quiet.wav')
    const audio = wave(2, 480000, (frame, channel) => {
      if (channel === 0 && frame === 1) return 0.00001
      if (channel === 1 && frame === 479999) return 0.00002
      return 0
    })
    await writeFile(source, audio)
    const [overview, detail] = await Promise.all([getWaveformPeaks(source), getWaveformPeaks(source, 'detail')])
    expect(overview.channels.map(channel => channel.length)).toEqual([OVERVIEW_BUCKETS, OVERVIEW_BUCKETS])
    expect(detail.channels.map(channel => channel.length)).toEqual([PEAK_BUCKETS, PEAK_BUCKETS])
    expect(overview.channels[0][0] / overview.channels[1].at(-1)!).toBeCloseTo(0.5, 2)
    expect(overview.channels[1][0]).toBe(0)
    expect(overview.channels[0].at(-1)).toBe(0)
    const cache = join(userData.folder, 'cache', 'peaks')
    const [name] = await readdir(cache)
    const stored = await readFile(join(cache, name))
    expect(stored.length).toBe(24 + 2 * OVERVIEW_BUCKETS)
    expect(stored.toString('ascii', 0, 4)).toBe('WFP5')
    vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    expect((await getWaveformPeaks(source, 'detail')).channels[1].at(-1)).toBeCloseTo(0.00002, 8)
    expect(await readFile(join(cache, name))).toEqual(stored)
    expect((await readFile(source)).equals(audio)).toBe(true)
  })

  it('compacts legacy prepared peaks in place without decoding their source again', async () => {
    const source = join(userData.folder, 'legacy.wav')
    await writeFile(source, wave(2, 1024, () => 0))
    await prepareWaveform(source, new AbortController().signal)
    const cache = join(userData.folder, 'cache', 'prepared-peaks')
    const [name] = await readdir(cache)
    const channels = [new Float32Array(PEAK_BUCKETS), new Float32Array(PEAK_BUCKETS)]
    channels[0][2] = 0.0001
    channels[1][PEAK_BUCKETS - 1] = 0.0002
    const header = Buffer.alloc(24)
    header.write('WFP4'); header.writeUInt16LE(2, 4); header.writeUInt16LE(2, 6)
    header.writeUInt32LE(PEAK_BUCKETS, 8); header.writeDoubleLE(30, 16)
    await writeFile(join(cache, name), Buffer.concat([header, ...channels.map(channel => Buffer.from(channel.buffer))]))
    const decoder = vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    await prepareWaveform(source, new AbortController().signal)
    const stored = await readFile(join(cache, name))
    expect(stored.length).toBe(2072)
    expect(stored.toString('ascii', 0, 4)).toBe('WFP5')
    const overview = await getWaveformPeaks(source)
    expect(overview.channels[0][0] / overview.channels[1].at(-1)!).toBeCloseTo(0.5, 2)
    expect((await getWaveformPeaks(source, 'detail')).channels[0]).toEqual(channels[0])
    expect(decoder).not.toHaveBeenCalled()
  })

  it('regenerates corrupt compact scales and does not retain zoom detail for previously selected files', async () => {
    const first = join(userData.folder, 'first.wav')
    const second = join(userData.folder, 'second.wav')
    await writeFile(first, wave(1, 32000, () => 0.0001))
    await writeFile(second, wave(1, 32000, () => 0.5))
    await getWaveformPeaks(first)
    const cache = join(userData.folder, 'cache', 'peaks')
    const [name] = await readdir(cache)
    const invalid = await readFile(join(cache, name))
    invalid.writeFloatLE(NaN, 12)
    await writeFile(join(cache, name), invalid)
    expect((await getWaveformPeaks(first)).channels[0][0]).toBeGreaterThan(0)
    await getWaveformPeaks(second)
    vi.spyOn(exportHelpers, 'getFfmpegPath').mockReturnValue(null)
    expect((await getWaveformPeaks(first)).channels[0][0]).toBeGreaterThan(0)
    await expect(getWaveformPeaks(first, 'detail')).rejects.toThrow('ffmpeg binary not found')
    expect((await readdir(cache)).filter(file => file.endsWith('.bin'))).toHaveLength(2)
  })
})
