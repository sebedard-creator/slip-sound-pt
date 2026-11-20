import { afterEach, beforeEach, expect, it, vi, type Mock } from 'vitest'
import { PreviewPlayer } from './previewPlayer'

interface FakeNode {
  context: unknown
  buffer?: AudioBuffer
  loop: boolean
  loopStart: number
  loopEnd: number
  onended: (() => void) | null
  when: number
  anchor: number
  remaining: number
  stopped: boolean
  finished: boolean
  playbackRate: { value: number; setValueAtTime: ReturnType<typeof vi.fn> }
  stop: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}
let now: number
let sourceDuration: number
let sourceOnset: number | null
let sourceChannels: number
let sourceChannel: number
let sourceLevel: number
let silentGap: { start: number; end: number } | undefined
let nodes: FakeNode[]
let events: { loaded: Mock; play: Mock; pause: Mock; ended: Mock; error: Mock; buffering: Mock }
let player: PreviewPlayer

async function flush() {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}
function endTime(node: FakeNode) {
  return node.stopped || node.finished || node.loop
    ? Infinity
    : node.anchor + node.remaining / node.playbackRate.value
}
async function advanceTo(target: number) {
  await flush()
  for (let i = 0; i < 2000; i++) {
    const next = [...nodes].sort((a, b) => endTime(a) - endTime(b))[0]
    if (!next || endTime(next) > target) break
    now = endTime(next)
    next.finished = true
    next.onended?.()
    await flush()
  }
  now = target
  await flush()
}
function currentNode() {
  return [...nodes].reverse().find((node) => !node.stopped && !node.finished && node.when <= now)!
}

function audioResponse(input: string | URL) {
  const url = new URL(String(input))
  if (url.searchParams.get('preview') === 'info')
    return new Response(
      JSON.stringify({
        duration: sourceDuration,
        channels: sourceChannels,
        sampleRate: 48000,
        version: 'a'.repeat(64)
      })
    )
  if (url.searchParams.get('preview') === 'onset') {
    const position = sourceOnset !== null && sourceOnset < sourceDuration ? sourceOnset : null
    return Response.json({
      position,
      end: position === null ? sourceDuration : position + 1 / 48000
    })
  }
  expect(url.searchParams.get('preview')).toBe('chunk')
  const start = Number(url.searchParams.get('start')),
    seconds = Number(url.searchParams.get('seconds')),
    rate = Number(url.searchParams.get('rate'))
  expect(seconds).toBeLessThanOrEqual(4.04 + 1e-9)
  const requested = Math.round(seconds * rate)
  const frames = Math.max(0, Math.min(requested, Math.round((sourceDuration - start) * rate)))
  const bytes = new ArrayBuffer(24 + frames * sourceChannels * 4),
    view = new DataView(bytes)
  view.setUint32(0, 0x50434d31, false)
  view.setUint16(4, sourceChannels, true)
  view.setUint16(6, frames < requested ? 1 : 0, true)
  view.setUint32(8, rate, true)
  view.setUint32(12, frames, true)
  view.setFloat64(16, start, true)
  for (let frame = 0; frame < frames; frame++) {
    const time = start + frame / rate
    if (
      sourceOnset !== null &&
      time >= sourceOnset &&
      !(silentGap && time >= silentGap.start && time < silentGap.end)
    ) {
      view.setFloat32(24 + (frame * sourceChannels + sourceChannel) * 4, sourceLevel, true)
    }
  }
  return new Response(bytes)
}

beforeEach(() => {
  now = 0
  sourceDuration = 100
  sourceOnset = 0
  sourceChannels = 8
  sourceChannel = 0
  sourceLevel = 0.25
  silentGap = undefined
  nodes = []
  events = {
    loaded: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    ended: vi.fn(),
    error: vi.fn(),
    buffering: vi.fn()
  }
  vi.stubGlobal('window', { location: { href: 'http://preview.test/' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input) => audioResponse(input))
  )
  vi.stubGlobal(
    'AudioContext',
    class {
      get currentTime() {
        return now
      }
      sampleRate = 8000
      destination = {}
      resume = async () => {}
      close = async () => {}
      createBuffer = (channels: number, frames: number, rate: number) => {
        const data = Array.from({ length: channels }, () => new Float32Array(frames))
        return {
          duration: frames / rate,
          numberOfChannels: channels,
          length: frames,
          sampleRate: rate,
          getChannelData: (channel: number) => data[channel]
        }
      }
      createGain = () => ({
        gain: { value: 1, setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn()
      })
      createChannelSplitter = () => ({ connect: vi.fn(), disconnect: vi.fn() })
      createBufferSource = () => {
        const node: FakeNode = {
          context: this,
          loop: false,
          loopStart: 0,
          loopEnd: 0,
          onended: null,
          when: Infinity,
          anchor: Infinity,
          remaining: 0,
          stopped: false,
          finished: false,
          playbackRate: { value: 1, setValueAtTime: vi.fn() },
          stop: vi.fn(),
          start: vi.fn(),
          connect: vi.fn(),
          disconnect: vi.fn()
        }
        node.playbackRate.setValueAtTime.mockImplementation((value: number) => {
          if (now >= node.anchor)
            node.remaining = Math.max(
              0,
              node.remaining - (now - node.anchor) * node.playbackRate.value
            )
          node.anchor = Math.max(now, node.when)
          node.playbackRate.value = value
        })
        node.stop.mockImplementation(() => {
          node.stopped = true
        })
        node.start.mockImplementation((when: number, offset: number, duration?: number) => {
          node.when = when
          node.anchor = when
          node.remaining = duration ?? node.buffer!.duration - offset
        })
        nodes.push(node)
        return node
      }
    }
  )
  player = new PreviewPlayer(events)
})
afterEach(() => {
  player.dispose()
  vi.unstubAllGlobals()
})

it('starts a twelve-minute file after its first bounded window and schedules only a few windows ahead', async () => {
  sourceDuration = 720
  player.load('long.wav', 720)
  expect(fetch).not.toHaveBeenCalled()
  await player.play()
  await flush()
  expect(player.paused).toBe(false)
  expect(player.duration).toBe(720)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(nodes.filter((node) => !node.stopped && !node.finished)).toHaveLength(3)
  const windows = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => new URL(String(url)).searchParams.get('preview') === 'chunk')
  expect(windows).toHaveLength(3)
  expect(
    windows.every(
      ([url]) => Number(new URL(String(url)).searchParams.get('seconds')) <= 4.04 + 1e-9
    )
  ).toBe(true)
})

it('changes speed live through -99% and +100% without restarting the active audio node or jumping', async () => {
  player.load('audio.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 10)
  expect(player.currentTime).toBeCloseTo(10, 6)
  const active = currentNode()
  player.playbackRate = 0.01
  expect(player.currentTime).toBeCloseTo(10, 6)
  await advanceTo(now + 10)
  expect(player.currentTime).toBeCloseTo(10.1, 6)
  player.playbackRate = 2
  expect(active.stop).not.toHaveBeenCalled()
  await advanceTo(now + 5)
  expect(player.currentTime).toBeCloseTo(20.1, 6)
  player.playbackRate = 1
  expect(player.currentTime).toBeCloseTo(20.1, 6)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(events.error).not.toHaveBeenCalled()
})

it('keeps short loops on the audio thread with source-time seek, pause and resume', async () => {
  player.load('audio.wav')
  await player.play()
  await flush()
  player.currentTime = 10
  player.setLoop({ start: 10, end: 12 })
  player.playbackRate = 0.5
  await flush()
  const looping = nodes.at(-1)!
  expect(looping.loop).toBe(true)
  await advanceTo(looping.when + 6)
  expect(player.currentTime).toBeCloseTo(11, 6)
  player.playbackRate = 2
  await advanceTo(now + 2)
  expect(player.currentTime).toBeCloseTo(11, 6)
  player.pause()
  await advanceTo(now + 10)
  expect(player.currentTime).toBeCloseTo(11, 6)
  await player.play()
  await flush()
  await advanceTo(nodes.at(-1)!.when + 0.25)
  expect(player.currentTime).toBeCloseTo(11.5, 6)
})

it('keeps fractional-speed scheduling on the native Float32 audio clock', async () => {
  player.playbackRate = 1.333
  player.load('audio.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 10)
  expect(player.currentTime).toBeCloseTo(10 * Math.fround(1.333), 9)
  expect(player.playbackRate).toBe(1.333)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(events.error).not.toHaveBeenCalled()
})

it('loops long selections across native scheduled windows without advancing through missing audio', async () => {
  player.load('audio.wav')
  player.setLoop({ start: 10, end: 20 })
  player.currentTime = 10
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 35)
  expect(player.currentTime).toBeCloseTo(15, 6)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(events.error).not.toHaveBeenCalled()
  expect(nodes.filter((node) => !node.stopped && !node.finished).length).toBeLessThanOrEqual(3)
})

it('cancels pending autoplay when paused during metadata loading', async () => {
  let finish!: () => void
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (input) =>
        new Promise((resolve) => {
          finish = () => resolve(audioResponse(input))
        })
    )
  )
  player.load('audio.wav')
  const playing = player.play()
  await flush()
  player.pause()
  finish()
  await playing
  expect(nodes).toHaveLength(0)
  expect(events.play).not.toHaveBeenCalled()
  expect(events.buffering).toHaveBeenLastCalledWith(false)
})

it('cancels a pending audio window without starting late autoplay or reporting a false error', async () => {
  vi.mocked(fetch).mockImplementation(async (input, options) => {
    const response = audioResponse(String(input))
    if (new URL(String(input)).searchParams.get('preview') !== 'chunk') return response
    return {
      ok: true,
      arrayBuffer: () =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal!.reason), {
            once: true
          })
        })
    } as unknown as Response
  })
  player.load('audio.wav')
  const pending = player.play()
  await flush()
  player.pause()
  await pending
  expect(nodes).toHaveLength(0)
  expect(events.play).not.toHaveBeenCalled()
  expect(events.error).not.toHaveBeenCalled()
})

it('ignores metadata from an obsolete selection and plays only the current file', async () => {
  let finish!: () => void
  vi.mocked(fetch).mockImplementation(async (input) => {
    if (new URL(String(input)).pathname.endsWith('/first.wav'))
      return new Promise<Response>((resolve) => {
        finish = () => resolve(audioResponse(String(input)))
      })
    return audioResponse(String(input))
  })
  player.load('first.wav')
  const first = player.play()
  await flush()
  player.load('second.wav')
  await player.play()
  await flush()
  finish()
  await first
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(events.error).not.toHaveBeenCalled()
  const chunks = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => new URL(String(url)).searchParams.get('preview') === 'chunk')
  expect(chunks.every(([url]) => new URL(String(url)).pathname.endsWith('/second.wav'))).toBe(true)
})

it('freezes source time during an underrun and resumes without skipping unheard audio', async () => {
  let finish!: () => void
  let held = false
  vi.mocked(fetch).mockImplementation(async (input) => {
    const url = new URL(String(input)),
      response = audioResponse(url)
    if (
      url.searchParams.get('preview') === 'chunk' &&
      Number(url.searchParams.get('start')) > 0 &&
      !held
    ) {
      held = true
      return {
        ok: true,
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) => {
            finish = async () => resolve(await response.arrayBuffer!())
          })
      } as Response
    }
    return response
  })
  player.load('audio.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 5)
  expect(player.paused).toBe(true)
  expect(player.currentTime).toBeCloseTo(4, 6)
  expect(events.buffering).toHaveBeenLastCalledWith(true)
  finish()
  await flush()
  expect(player.paused).toBe(false)
  await advanceTo(nodes.find((node) => !node.stopped && !node.finished)!.when + 0.25)
  expect(player.currentTime).toBeCloseTo(4.25, 6)
  expect(events.error).not.toHaveBeenCalled()
})

it('switches mono routing for the active and queued windows without restarting playback', async () => {
  player.load('audio.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 2)
  const active = currentNode()
  player.setSumToMono(true)
  expect(player.currentTime).toBeCloseTo(2, 6)
  player.setSumToMono(false)
  expect(active.stop).not.toHaveBeenCalled()
  expect(player.paused).toBe(false)
})

it('seeks directly to a late window rather than fetching preceding minutes', async () => {
  sourceDuration = 720
  player.load('audio.wav')
  player.currentTime = 600
  await player.play()
  await flush()
  const chunks = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => new URL(String(url)).searchParams.get('preview') === 'chunk')
  expect(Number(new URL(String(chunks[0][0])).searchParams.get('start'))).toBeCloseTo(599.98)
  expect(player.currentTime).toBe(600)
})

it('ends at actual decoded EOF and can replay from the beginning', async () => {
  sourceDuration = 5.25
  player.load('audio.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 6)
  expect(player.ended).toBe(true)
  expect(player.paused).toBe(true)
  expect(player.duration).toBeCloseTo(5.25)
  expect(events.ended).toHaveBeenCalledTimes(1)
  await player.play()
  await flush()
  expect(player.ended).toBe(false)
  expect(player.currentTime).toBe(0)
})

it('reports a playback failure once and releases the loading state', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('Audio unavailable', { status: 404 }))
  )
  player.load('audio.wav')
  await expect(player.play()).rejects.toThrow('Audio unavailable')
  expect(events.error).toHaveBeenCalledTimes(1)
  expect(events.buffering).toHaveBeenLastCalledWith(false)
  expect(player.paused).toBe(true)
  expect(nodes).toHaveLength(0)
})

it('skips only the initial digital zeros, retaining very quiet sound in channels beyond the eight displayed lanes', async () => {
  sourceChannels = 9
  sourceChannel = 8
  sourceOnset = 1.25
  sourceLevel = 1e-20
  player.setVolume(0)
  player.setSumToMono(true)
  player.load('quiet-nine-channel.wav')
  await player.play()
  await flush()
  expect(player.currentTime).toBe(1.25)
  expect(nodes[0].start.mock.calls[0][1]).toBe(1.25)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => new URL(String(url)).searchParams.get('preview') === 'onset')
  ).toBe(false)
})

it('uses one streaming onset request for a long prefix instead of requesting every silent window', async () => {
  sourceDuration = 720
  sourceOnset = 600.125
  player.load('long-prefix.wav', 720)
  player.playbackRate = 0.01
  await player.play()
  await flush()
  expect(player.currentTime).toBe(600.125)
  expect(nodes[0].playbackRate.value).toBe(Math.fround(0.01))
  const requests = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)))
  const scans = requests.filter((url) => url.searchParams.get('preview') === 'onset')
  expect(scans).toHaveLength(1)
  expect(scans[0].searchParams.get('start')).toBe('4')
  expect(scans[0].searchParams.get('priority')).toBe('1')
  expect(
    requests.filter((url) => url.searchParams.get('preview') === 'chunk').length
  ).toBeLessThanOrEqual(4)
})

it('reschedules correctly when the first sound is in a decoded window padding area', async () => {
  sourceOnset = 4.01
  player.load('boundary.wav')
  await player.play()
  await flush()
  expect(player.currentTime).toBeCloseTo(4.01, 6)
  expect(nodes[0].start.mock.calls[0][1]).toBeCloseTo(0.03, 6)
  expect(player.paused).toBe(false)
  expect(events.play).toHaveBeenCalledTimes(1)
})

it('honors an explicit seek to zero and selected-region boundaries even inside the initial silence', async () => {
  sourceOnset = 2
  player.load('manual.wav')
  player.currentTime = 0
  await player.play()
  await flush()
  expect(player.currentTime).toBe(0)
  expect(nodes[0].start.mock.calls[0][1]).toBe(0)
  player.load('region.wav')
  player.setLoop({ start: 0, end: 3 })
  await player.play()
  await flush()
  expect(player.currentTime).toBe(0)
  expect(nodes.at(-1)!.loopStart).toBe(0)
  expect(nodes.at(-1)!.loopEnd).toBe(3)
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => new URL(String(url)).searchParams.get('preview') === 'onset')
  ).toBe(false)
})

it('keeps pauses inside the sound and resumes at the paused source position', async () => {
  sourceOnset = 0.5
  silentGap = { start: 2, end: 5 }
  player.load('interior-silence.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 3)
  expect(player.currentTime).toBeCloseTo(3.5, 6)
  player.pause()
  await advanceTo(now + 5)
  await player.play()
  await flush()
  expect(player.currentTime).toBeCloseTo(3.5, 6)
  expect(events.error).not.toHaveBeenCalled()
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) => new URL(String(url)).searchParams.get('preview') === 'onset')
  ).toBe(false)
})

it.each([2.5, 20])(
  'ends a wholly silent %s-second file without starting audio and reuses its result on replay',
  async (duration) => {
    sourceDuration = duration
    sourceOnset = null
    player.load('silent.wav', duration)
    await player.play()
    await flush()
    expect(player.paused).toBe(true)
    expect(player.ended).toBe(true)
    expect(player.duration).toBe(duration)
    expect(nodes).toHaveLength(0)
    expect(events.play).not.toHaveBeenCalled()
    expect(events.buffering).toHaveBeenLastCalledWith(false)
    const requests = vi.mocked(fetch).mock.calls.length
    await player.play()
    await flush()
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requests)
    expect(events.error).not.toHaveBeenCalled()
  }
)

it('replays from the cached first sound after EOF without re-running the prefix scan', async () => {
  sourceDuration = 12
  sourceOnset = 8.125
  player.load('replay.wav')
  await player.play()
  await flush()
  await advanceTo(nodes[0].when + 5)
  expect(player.ended).toBe(true)
  await player.play()
  await flush()
  expect(player.currentTime).toBe(8.125)
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => new URL(String(url)).searchParams.get('preview') === 'onset')
  ).toHaveLength(1)
})

it('aborts a pending onset scan and never seeks or starts audio for an obsolete selection', async () => {
  sourceOnset = 12
  let finish!: () => void
  let scanSignal: AbortSignal | undefined
  vi.mocked(fetch).mockImplementation(async (input, options) => {
    const response = audioResponse(String(input))
    if (new URL(String(input)).searchParams.get('preview') !== 'onset') return response
    scanSignal = options?.signal as AbortSignal
    return new Promise<Response>((resolve) => {
      finish = () => resolve(response)
    })
  })
  player.load('first.wav')
  const old = player.play()
  await flush()
  expect(scanSignal).toBeDefined()
  player.pause()
  expect(scanSignal!.aborted).toBe(true)
  sourceOnset = 0
  player.load('second.wav')
  await player.play()
  await flush()
  finish()
  await old
  expect(player.currentTime).toBe(0)
  expect(events.play).toHaveBeenCalledTimes(1)
  expect(events.error).not.toHaveBeenCalled()
})

it('releases loading and reports a failed silence scan once without starting audio', async () => {
  sourceOnset = 12
  vi.mocked(fetch).mockImplementation(async (input) =>
    new URL(String(input)).searchParams.get('preview') === 'onset'
      ? new Response('Could not inspect audio start', { status: 422 })
      : audioResponse(String(input))
  )
  player.load('unreadable-prefix.wav')
  await expect(player.play()).rejects.toThrow('Could not inspect audio start')
  expect(player.paused).toBe(true)
  expect(events.error).toHaveBeenCalledTimes(1)
  expect(events.buffering).toHaveBeenLastCalledWith(false)
  expect(nodes).toHaveLength(0)
})
