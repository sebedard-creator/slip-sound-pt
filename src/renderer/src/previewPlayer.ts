import { validateVarispeed } from '../../shared/varispeed'
import {
  MAX_PREVIEW_BYTES,
  PREVIEW_CHUNK_SECONDS,
  PREVIEW_PADDING_SECONDS,
  type PreviewAudioInfo
} from '../../shared/previewAudio'
import { connectPreviewOutput } from './monoPreview'
import earProtectionWorkletUrl from './earProtection.worklet?worker&url'
import {
  fetchPreviewInfo,
  fetchPreviewOnset,
  fetchPreviewWindow,
  type PreviewWindow
} from './previewBuffers'

function firstSoundFrame(buffer: AudioBuffer): number | undefined {
  let first = buffer.length
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel)
    for (let frame = 0; frame < first; frame++) {
      if (samples[frame] !== 0) {
        first = frame
        break
      }
    }
  }
  return first < buffer.length ? first : undefined
}

// AudioBufferSource supports the complete 0.01–2 range, including rates rejected
// by HTMLMediaElement. One decoded sound is retained; waveform peaks stay cached.
// Only bounded windows of that sound are decoded, scheduled ahead on the audio clock.
interface Segment {
  node: AudioBufferSourceNode
  disconnect: () => void
  from: number
  to: number
  when: number
  nativeLoop: boolean
}
interface WindowSpec {
  key: string
  start: number
  seconds: number
  coreEnd: number
  nativeLoop: boolean
}

export class PreviewPlayer {
  private context?: AudioContext
  private gain?: GainNode
  private outputGate?: GainNode
  private protectionNode?: AudioWorkletNode
  private protectionModule?: Promise<void>
  private protectionChannels = 0
  private protectionEnabled = false
  private protectionFailed = false
  private disposed = false
  private url?: string
  private info?: PreviewAudioInfo
  private infoPromise?: Promise<PreviewAudioInfo>
  private infoAbort?: AbortController
  private onsetAbort?: AbortController
  private leadingPosition?: number | null
  private skipLeading = true
  private version = 0
  private generation = 0
  private epoch = 0
  private pendingPlay = false
  private playingPromise?: { generation: number; promise: Promise<void> }
  private windows = new Map<string, PreviewWindow>()
  private requests = new Map<
    string,
    { controller: AbortController; promise: Promise<PreviewWindow> }
  >()
  private segments: Segment[] = []
  private durationHint = 0
  private actualDuration?: number
  private offset = 0
  private startedAt = 0
  private rate = 1
  private region: { start: number; end: number } | null = null
  private repeating = false
  private level = 1
  private sumToMono = false
  paused = true
  ended = false

  constructor(
    private events: {
      loaded: () => void
      play: () => void
      pause: () => void
      ended: () => void
      error: (error: unknown) => void
      buffering?: (loading: boolean) => void
    }
  ) {}

  get duration(): number {
    return this.actualDuration ?? (this.durationHint || this.info?.duration || 0)
  }
  get playbackRate(): number {
    return this.rate
  }
  // AudioParam stores Float32 values; matching its rate avoids tiny seams between windows.
  private get clockRate(): number {
    return Math.fround(this.rate)
  }
  set playbackRate(value: number) {
    const rate = validateVarispeed(value)
    const position = this.currentTime
    const now = this.context?.currentTime ?? 0
    const current = this.currentSegment()
    this.offset = position
    this.startedAt = Math.max(now, current?.when ?? now)
    this.rate = rate
    this.epoch++
    for (const segment of [...this.segments]) {
      if (segment !== current) this.removeSegment(segment, true)
    }
    current?.node.playbackRate.setValueAtTime(this.clockRate, now)
    if (!this.paused) this.refill()
  }

  get currentTime(): number {
    let position =
      this.offset +
      (!this.paused && this.context
        ? Math.max(0, this.context.currentTime - this.startedAt) * this.clockRate
        : 0)
    const loop = this.effectiveRange()
    if (loop) {
      if (this.repeating && !this.ended && position >= loop.end)
        position = loop.start + ((position - loop.start) % (loop.end - loop.start))
      else position = Math.min(position, loop.end)
    }
    return this.actualDuration === undefined ? position : Math.min(position, this.actualDuration)
  }

  set currentTime(value: number) {
    if (!Number.isFinite(value)) return
    this.skipLeading = false
    const position = Math.max(
      0,
      this.actualDuration === undefined ? value : Math.min(this.actualDuration, value)
    )
    this.ended = false
    if (this.pendingPlay || !this.paused) this.restart(position)
    else this.offset = position
  }

  setVolume(value: number): void {
    this.level = value
    if (this.gain) this.gain.gain.setTargetAtTime(value, this.context!.currentTime, 0.005)
  }

  setSumToMono(enabled: boolean): void {
    if (enabled === this.sumToMono) return
    this.sumToMono = enabled
    for (const segment of this.segments) {
      segment.disconnect()
      segment.disconnect = connectPreviewOutput(segment.node, this.gain!, enabled)
    }
    if (this.context && this.info && (this.protectionEnabled || this.protectionNode)) {
      this.muteProtectionOutput()
      void this.ensureProtection().catch(() => { /* Failure already stops and reports playback. */ })
    }
  }

  async setEarProtection(enabled: boolean): Promise<void> {
    this.protectionEnabled = enabled === true
    this.protectionFailed = false
    if (!this.protectionEnabled) {
      if (this.context) {
        this.protectionNode?.parameters.get('enabled')?.setValueAtTime(0, this.context.currentTime)
        this.outputGate?.gain.setTargetAtTime(1, this.context.currentTime, .005)
      }
      return
    }
    if (this.context && this.info) {
      if (!this.protectionNode) this.muteProtectionOutput()
      await this.ensureProtection().catch(() => { /* Failure already stops and reports playback. */ })
    }
  }

  private failProtection(error: unknown): void {
    if (this.disposed || !this.protectionEnabled || this.protectionFailed) return
    this.protectionFailed = true
    this.muteProtectionOutput()
    this.pause()
    this.events.error(new Error('Ear Protection is unavailable. Playback stopped; turn it off to listen without it.', { cause: error }))
  }

  private retireProtectionNode(): void {
    const node = this.protectionNode
    if (!node) return
    node.onprocessorerror = null
    node.port.postMessage({ type: 'dispose' }); node.disconnect(); node.port.close()
    this.protectionNode = undefined; this.protectionChannels = 0
  }

  private muteProtectionOutput(): void {
    if (!this.outputGate || !this.context) return
    const now = this.context.currentTime
    this.outputGate.gain.cancelScheduledValues(now)
    this.outputGate.gain.setValueAtTime(0, now)
  }

  private async ensureProtection(): Promise<void> {
    const context = this.context
    if (!context || !this.info || (!this.protectionEnabled && !this.protectionNode)) return
    try {
      if (!this.protectionModule) this.protectionModule = context.audioWorklet.addModule(earProtectionWorkletUrl)
        .catch(error => { this.protectionModule = undefined; throw error })
      await this.protectionModule
      if (this.disposed || context !== this.context || !this.info) return
      const channels = context.destination.channelCount
      // Protect the actual monitoring mix. Otherwise a surround-to-stereo
      // speaker downmix after the limiter could create a new, larger peak.
      this.outputGate!.channelCount = channels
      if (!this.protectionNode || channels !== this.protectionChannels) {
        const node = new AudioWorkletNode(context, 'slip-sound-ear-protection', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [channels],
          channelCount: channels, channelCountMode: 'explicit', channelInterpretation: 'discrete',
          processorOptions: { channels }, parameterData: { enabled: this.protectionEnabled ? 1 : 0 }
        })
        node.onprocessorerror = event => {
          if (this.protectionNode !== node || this.disposed) return
          this.muteProtectionOutput()
          this.outputGate!.disconnect(); this.retireProtectionNode()
          this.outputGate!.connect(context.destination)
          if (this.protectionEnabled) this.failProtection(event)
          else this.outputGate!.gain.setTargetAtTime(1, context.currentTime, .005)
        }
        this.muteProtectionOutput()
        this.outputGate!.disconnect()
        this.retireProtectionNode()
        this.outputGate!.connect(node); node.connect(context.destination)
        this.protectionNode = node; this.protectionChannels = channels
      }
      this.protectionNode.parameters.get('enabled')!.setValueAtTime(this.protectionEnabled ? 1 : 0, context.currentTime)
      this.outputGate!.gain.setTargetAtTime(1, context.currentTime, .005)
    } catch (error) {
      if (this.disposed) return
      if (!this.protectionEnabled) { this.outputGate!.gain.setTargetAtTime(1, context.currentTime, .005); return }
      this.failProtection(error)
      throw error
    }
  }

  private resetProtection(): void {
    this.protectionNode?.port.postMessage({ type: 'reset' })
  }

  private flushProtection(): void {
    this.protectionNode?.port.postMessage({ type: 'flush' })
  }

  setPlaybackRange(region: { start: number; end: number } | null, repeating: boolean): void {
    const next =
      region &&
      Number.isFinite(region.start) &&
      Number.isFinite(region.end) &&
      region.start >= 0 &&
      region.end > region.start
        ? { start: region.start, end: region.end }
        : null
    const shouldRepeat = repeating === true && (region === null || !!next)
    if (
      next?.start === this.region?.start &&
      next?.end === this.region?.end &&
      shouldRepeat === this.repeating
    )
      return
    const position = this.currentTime
    this.region = next
    this.repeating = shouldRepeat
    if (this.pendingPlay || !this.paused) this.restart(position)
    else this.offset = position
  }

  private effectiveRange(): { start: number; end: number } | null {
    if (this.region) {
      const end = Math.min(this.region.end, this.actualDuration ?? Infinity)
      return end > this.region.start ? { start: this.region.start, end } : null
    }
    // Whole-file repeats use decoded EOF, never a potentially inaccurate duration hint.
    return this.repeating && this.actualDuration !== undefined && this.actualDuration > 0
      ? { start: 0, end: this.actualDuration }
      : null
  }

  private getContext(): AudioContext {
    if (!this.context) {
      this.context = new AudioContext()
      this.gain = this.context.createGain()
      this.gain.gain.value = this.level
      this.outputGate = this.context.createGain()
      this.outputGate.channelCount = this.context.destination.channelCount
      this.outputGate.channelCountMode = 'explicit'
      this.outputGate.channelInterpretation = 'speakers'
      this.outputGate.gain.value = this.protectionEnabled ? 0 : 1
      this.gain.connect(this.outputGate)
      this.outputGate.connect(this.context.destination)
    }
    return this.context
  }

  load(url?: string, duration?: number | null): void {
    this.pause()
    this.resetProtection()
    this.version++
    this.url = url
    this.info = undefined
    this.infoPromise = undefined
    this.actualDuration = undefined
    this.durationHint = duration && Number.isFinite(duration) && duration > 0 ? duration : 0
    this.windows.clear()
    this.offset = 0
    this.region = null
    this.repeating = false
    this.leadingPosition = undefined
    this.skipLeading = true
    this.ended = false
  }

  private async metadata(): Promise<PreviewAudioInfo> {
    if (this.info) return this.info
    if (this.infoPromise) return this.infoPromise
    if (!this.url) throw new Error('Select an audio file')
    const version = this.version
    const controller = (this.infoAbort = new AbortController())
    const promise = fetchPreviewInfo(this.url, controller.signal).then((info) => {
      controller.signal.throwIfAborted()
      if (version !== this.version) throw new DOMException('Selection changed', 'AbortError')
      this.info = info
      this.events.loaded()
      return info
    })
    this.infoPromise = promise
    try {
      return await promise
    } finally {
      if (this.infoPromise === promise) this.infoPromise = undefined
    }
  }

  private spec(position: number): WindowSpec {
    const rate = this.context!.sampleRate
    const padding = Math.round(PREVIEW_PADDING_SECONDS * rate)
    const coreFrames = Math.max(
      1,
      Math.min(
        PREVIEW_CHUNK_SECONDS * rate,
        Math.floor(MAX_PREVIEW_BYTES / (4 * this.info!.channels)) - 2 * padding
      )
    )
    const loop = this.effectiveRange()
    const nativeLoop = this.repeating && !!loop && (loop.end - loop.start) * rate <= coreFrames
    const coreStart = nativeLoop
      ? Math.round(loop!.start * rate)
      : Math.floor((position * rate + 1e-6) / coreFrames) * coreFrames
    const coreEnd = nativeLoop ? Math.round(loop!.end * rate) : coreStart + coreFrames
    const start = Math.max(0, coreStart - padding)
    const frames = coreEnd + padding - start
    return {
      key: `${start}:${frames}`,
      start: start / rate,
      seconds: frames / rate,
      coreEnd: coreEnd / rate,
      nativeLoop
    }
  }

  private async window(spec: WindowSpec, priority: boolean): Promise<PreviewWindow> {
    // A native repeat may reuse a larger decoded window that already contains its bounds.
    const range = spec.nativeLoop ? this.effectiveRange() : null
    const covering =
      range &&
      [...this.windows].find(
        ([, value]) =>
          value.buffer &&
          range.start >= value.start &&
          range.end <= value.end + 1 / this.context!.sampleRate
      )
    const key = this.windows.has(spec.key) ? spec.key : (covering?.[0] ?? spec.key)
    const cached = this.windows.get(key)
    if (cached) {
      this.windows.delete(key)
      this.windows.set(key, cached)
      return cached
    }
    const existing = this.requests.get(spec.key)
    if (existing) return existing.promise
    const version = this.version
    const controller = new AbortController()
    const promise = fetchPreviewWindow(
      this.url!,
      this.info!,
      this.context!,
      spec.start,
      spec.seconds,
      controller.signal,
      priority
    ).then((window) => {
      controller.signal.throwIfAborted()
      if (version !== this.version) throw new DOMException('Selection changed', 'AbortError')
      if (window.eof) {
        this.actualDuration = window.end
        this.events.loaded()
      }
      this.windows.set(spec.key, window)
      while (this.windows.size > 3) this.windows.delete(this.windows.keys().next().value!)
      return window
    })
    const request = { controller, promise }
    this.requests.set(spec.key, request)
    try {
      return await promise
    } finally {
      if (this.requests.get(spec.key) === request) this.requests.delete(spec.key)
    }
  }

  async play(): Promise<void> {
    if (!this.url || !this.paused) return
    if (this.playingPromise?.generation === this.generation) return this.playingPromise.promise
    const generation = ++this.generation
    this.protectionFailed = false
    this.pendingPlay = true
    this.events.buffering?.(true)
    const promise = (async () => {
      try {
        const context = this.getContext()
        await context.resume()
        if (!this.pendingPlay || generation !== this.generation) return
        await this.metadata()
        if (!this.pendingPlay || generation !== this.generation) return
        await this.ensureProtection()
        if (!this.pendingPlay || generation !== this.generation) return
        const loop = this.effectiveRange()
        if (
          this.ended ||
          (this.actualDuration !== undefined && this.offset >= this.actualDuration)
        ) {
          this.offset = loop?.start ?? 0
          this.skipLeading = true
        }
        if (loop && (this.offset < loop.start || this.offset >= loop.end)) this.offset = loop.start
        const skip = this.skipLeading && !this.region && this.offset === 0
        if (skip && this.leadingPosition === null) {
          this.finish()
          return
        }
        let position =
          skip && typeof this.leadingPosition === 'number' ? this.leadingPosition : this.offset
        let spec = this.spec(position)
        let window = await this.window(spec, true)
        if (!this.pendingPlay || generation !== this.generation) return
        if (skip && this.leadingPosition === undefined && window.buffer) {
          const first = firstSoundFrame(window.buffer)
          if (first !== undefined) position = window.start + first / window.buffer.sampleRate
          else if (window.eof) {
            this.leadingPosition = null
            this.finish()
            return
          } else {
            const controller = (this.onsetAbort = new AbortController())
            try {
              const onset = await fetchPreviewOnset(
                this.url!,
                this.info!,
                spec.coreEnd,
                controller.signal
              )
              if (!this.pendingPlay || generation !== this.generation) return
              if (onset.position === null) {
                this.leadingPosition = null
                this.actualDuration = onset.end
                this.events.loaded()
                this.finish()
                return
              }
              position = onset.position
            } finally {
              if (this.onsetAbort === controller) this.onsetAbort = undefined
            }
          }
          this.leadingPosition = position
          const next = this.spec(position)
          const range = this.effectiveRange()
          const covered =
            this.repeating &&
            range &&
            range.start >= window.start &&
            range.end <= window.end + 1 / context.sampleRate
          if (next.key !== spec.key && !covered) {
            spec = next
            window = await this.window(spec, true)
            if (!this.pendingPlay || generation !== this.generation) return
          }
        }
        if (!window.buffer || position >= window.end) {
          this.finish()
          return
        }
        this.offset = position
        this.skipLeading = false
        this.ended = false
        this.startedAt = context.currentTime + 0.02
        this.paused = false
        this.append(window, spec, this.offset, this.startedAt)
        this.events.buffering?.(false)
        this.events.play()
        this.refill()
      } catch (error) {
        if (!this.pendingPlay || generation !== this.generation) return
        this.pause()
        this.events.error(error)
        throw error
      }
    })()
    this.playingPromise = { generation, promise }
    try {
      await promise
    } finally {
      if (this.playingPromise?.promise === promise) this.playingPromise = undefined
    }
  }

  private append(window: PreviewWindow, spec: WindowSpec, from: number, when: number): void {
    const context = this.context!
    const loop = this.effectiveRange()
    const to = Math.min(
      spec.coreEnd,
      window.end,
      loop?.end ?? Infinity,
      this.actualDuration ?? Infinity
    )
    if (!window.buffer || to <= from) return
    const node = context.createBufferSource()
    node.buffer = window.buffer
    node.playbackRate.value = this.clockRate
    const nativeLoop =
      this.repeating &&
      !!loop &&
      loop.start >= window.start &&
      loop.end <= window.end + 1 / context.sampleRate
    node.loop = nativeLoop
    if (nativeLoop) {
      node.loopStart = loop!.start - window.start
      node.loopEnd = loop!.end - window.start
    }
    const segment: Segment = {
      node,
      disconnect: connectPreviewOutput(node, this.gain!, this.sumToMono),
      from,
      to,
      when,
      nativeLoop
    }
    this.segments.push(segment)
    node.onended = () => {
      if (!this.segments.includes(segment)) return
      this.removeSegment(segment, false)
      if (!this.pendingPlay) return
      if (!this.segments.length) {
        const atEnd = !!loop && to >= loop.end - 1e-8
        const next = atEnd ? loop!.start : to
        if (
          (atEnd && !this.repeating) ||
          (!loop && this.actualDuration !== undefined && next >= this.actualDuration - 1e-8)
        )
          this.finish()
        else this.restart(next, false)
      } else this.refill()
    }
    if (nativeLoop) node.start(when, Math.max(0, from - window.start))
    else node.start(when, Math.max(0, from - window.start), to - from)
  }

  private currentSegment(): Segment | undefined {
    const now = this.context?.currentTime ?? 0
    return [...this.segments].reverse().find((segment) => segment.when <= now) ?? this.segments[0]
  }

  private refill(): void {
    const epoch = this.epoch
    const generation = this.generation
    void (async () => {
      while (
        this.pendingPlay &&
        !this.paused &&
        this.segments.length < 3 &&
        epoch === this.epoch &&
        generation === this.generation
      ) {
        const last = this.segments.at(-1)
        if (!last || last.nativeLoop) return
        const loop = this.effectiveRange()
        const atEnd = !!loop && last.to >= loop.end - 1e-8
        if (atEnd && !this.repeating) return
        const next = atEnd ? loop!.start : last.to
        if (!loop && this.actualDuration !== undefined && next >= this.actualDuration - 1e-8) return
        const spec = this.spec(next)
        const window = await this.window(spec, false)
        if (
          !this.pendingPlay ||
          this.paused ||
          epoch !== this.epoch ||
          generation !== this.generation
        )
          return
        if (this.segments.at(-1) !== last) return
        const now = this.context!.currentTime
        const when =
          last.when > now
            ? last.when + (last.to - last.from) / this.clockRate
            : now + (last.to - this.currentTime) / this.clockRate
        if (!window.buffer || next >= window.end) return
        if (when <= now) {
          this.restart(next, false)
          return
        }
        this.append(window, spec, next, when)
      }
    })().catch((error) => {
      if (generation !== this.generation || epoch !== this.epoch || !this.pendingPlay) return
      this.pause()
      this.events.error(error)
    })
  }

  private removeSegment(segment: Segment, stop: boolean): void {
    segment.node.onended = null
    if (stop) segment.node.stop()
    segment.disconnect()
    this.segments = this.segments.filter((value) => value !== segment)
  }

  private restart(position: number, abortRequests = true): void {
    this.generation++
    this.epoch++
    for (const segment of [...this.segments]) this.removeSegment(segment, true)
    this.flushProtection()
    if (abortRequests) this.abortRequests()
    this.paused = true
    this.offset = position
    this.ended = false
    void this.play().catch(() => {
      /* Playback already reported the failure through its error callback. */
    })
  }

  private abortRequests(): void {
    this.infoAbort?.abort()
    this.onsetAbort?.abort()
    this.onsetAbort = undefined
    if (!this.info) this.infoPromise = undefined
    for (const request of this.requests.values()) request.controller.abort()
    this.requests.clear()
  }

  private finish(): void {
    const position = this.currentTime
    this.pendingPlay = false
    this.paused = true
    this.ended = true
    this.offset = this.effectiveRange()?.end ?? this.actualDuration ?? position
    this.events.buffering?.(false)
    this.events.ended()
  }

  pause(): void {
    const position = this.currentTime
    this.pendingPlay = false
    this.generation++
    this.epoch++
    for (const segment of [...this.segments]) this.removeSegment(segment, true)
    this.flushProtection()
    this.abortRequests()
    this.offset = position
    this.paused = true
    this.events.buffering?.(false)
    this.events.pause()
  }

  dispose(): void {
    this.pause()
    this.disposed = true
    this.version++
    this.windows.clear()
    this.info = undefined
    this.url = undefined
    this.gain?.disconnect()
    this.outputGate?.disconnect()
    this.retireProtectionNode()
    if (this.context) void this.context.close().catch(() => {})
  }
}
