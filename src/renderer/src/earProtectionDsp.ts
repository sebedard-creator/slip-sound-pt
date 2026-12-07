// Monitoring only. Frequency weighting is applied to detectors, never to the
// audible signal. All channels share one attenuation envelope; there is no makeup gain.
export const EAR_PROTECTION_LOOKAHEAD_SECONDS = 0.005
export const EAR_PROTECTION_PEAK_CEILING = 0.5 // Sample peaks, approximately -6 dBFS.

type Coefficients = readonly [number, number, number, number, number]

function lowPass(rate: number, frequency: number): Coefficients {
  const w = 2 * Math.PI * Math.min(frequency, rate * .4) / rate
  const c = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2, a0 = 1 + alpha
  return [(1 - c) / (2 * a0), (1 - c) / a0, (1 - c) / (2 * a0), -2 * c / a0, (1 - alpha) / a0]
}

function presenceBand(rate: number): Coefficients {
  const w = 2 * Math.PI * Math.min(3000, rate * .4) / rate
  const alpha = Math.sin(w) / (2 * .75), a0 = 1 + alpha
  return [alpha / a0, 0, -alpha / a0, -2 * Math.cos(w) / a0, (1 - alpha) / a0]
}

function weighting(rate: number): [Coefficients, Coefficients] {
  // Bilinear K-weighting filters, evaluated at the actual playback sample rate.
  const k = Math.tan(Math.PI * Math.min(1681.974450955533, rate * .4) / rate)
  const q = .7071752369554196, vh = 10 ** (3.999843853973347 / 20), vb = vh ** .4996667741545416
  const a = 1 + k / q + k * k
  const shelf: Coefficients = [(vh + vb * k / q + k * k) / a, 2 * (k * k - vh) / a,
    (vh - vb * k / q + k * k) / a, 2 * (k * k - 1) / a, (1 - k / q + k * k) / a]
  const h = Math.tan(Math.PI * 38.13547087602444 / rate), hq = .5003270373238773, ha = 1 + h / hq + h * h
  return [shelf, [1, -2, 1, 2 * (h * h - 1) / ha, (1 - h / hq + h * h) / ha]]
}

export class EarProtectionDsp {
  readonly delayFrames: number
  private readonly ring: Float32Array[]
  private readonly states: Float64Array
  private readonly filters: Coefficients[]
  private readonly peaks: Float64Array
  private readonly peakFrames: Float64Array
  private readonly powerWindow: Float64Array[]
  private readonly powerSums = new Float64Array(3)
  private readonly levelAttack: number
  private readonly peakHoldFrames: number
  private readonly limiterAttack: number
  private readonly limiterRelease: number
  private readonly bypassRelease: number
  private writeAt = 0
  private frame = 0
  private front = 0
  private back = 0
  private peakCount = 0
  private powerAt = 0
  private referenceRatio = 1
  private referencePeak = 0
  private target = 1
  private levelGain = 1
  private transitionGain = 1
  private gain = 1
  private limiter = 1
  private heldPeak = 0
  private peakHold = 0
  private enabled = false

  constructor(readonly sampleRate: number, readonly channels: number) {
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000 ||
        !Number.isInteger(channels) || channels < 1 || channels > 32) throw new Error('Unsupported Ear Protection audio format.')
    this.delayFrames = Math.ceil(sampleRate * EAR_PROTECTION_LOOKAHEAD_SECONDS)
    this.ring = Array.from({ length: channels }, () => new Float32Array(this.delayFrames + 1))
    this.states = new Float64Array(channels * 8)
    this.filters = [...weighting(sampleRate), lowPass(sampleRate, 150), presenceBand(sampleRate)]
    this.peaks = new Float64Array(this.delayFrames + 2)
    this.peakFrames = new Float64Array(this.peaks.length)
    this.powerWindow = Array.from({ length: 3 }, () => new Float64Array(Math.ceil(sampleRate * .4)))
    this.peakHoldFrames = Math.ceil(sampleRate * .08)
    const coefficient = (seconds: number): number => 1 - Math.exp(-1 / (sampleRate * seconds))
    this.levelAttack = coefficient(.05)
    this.limiterAttack = coefficient(.0005); this.limiterRelease = coefficient(.15)
    this.bypassRelease = coefficient(.005)
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.clearDetectors(); this.limiter = 1; this.heldPeak = 0; this.peakHold = 0
  }

  reset(): void {
    this.referenceRatio = 1; this.referencePeak = 0; this.target = 1; this.levelGain = 1
    this.flush()
  }

  private clearDetectors(): void {
    this.states.fill(0); this.powerSums.fill(0)
    for (const band of this.powerWindow) band.fill(0)
    this.powerAt = 0
  }

  // A pause, seek or digital gap clears old audio, not the clip's listening level.
  // Relearning unity gain at each gap made every new phrase audibly duck again.
  flush(): void {
    for (const channel of this.ring) channel.fill(0)
    this.clearDetectors()
    this.writeAt = 0; this.frame = 0; this.front = 0; this.back = 0; this.peakCount = 0
    this.levelGain = Math.min(this.levelGain, this.target)
    this.transitionGain = this.enabled ? this.levelGain : 1
    this.gain = this.transitionGain; this.limiter = 1; this.heldPeak = 0; this.peakHold = 0
  }

  private filtered(value: number, channel: number, filter: number): number {
    const c = this.filters[filter], at = channel * 8 + filter * 2, states = this.states
    const out = c[0] * value + states[at]
    states[at] = c[1] * value - c[3] * out + states[at + 1]
    states[at + 1] = c[2] * value - c[4] * out
    return out
  }

  process(input: readonly Float32Array[], output: readonly Float32Array[]): void {
    const frames = output[0]?.length ?? 0, size = this.ring[0].length, queueSize = this.peaks.length
    for (let i = 0; i < frames; i++) {
      let peak = 0, weighted = 0, bass = 0, presence = 0
      for (let channel = 0; channel < this.channels; channel++) {
        const sample = input[channel]?.[i] ?? 0, value = Number.isFinite(sample) ? sample : 0
        this.ring[channel][this.writeAt] = value
        peak = Math.max(peak, Math.abs(value))
        if (this.enabled) {
          const k = this.filtered(this.filtered(value, channel, 0), channel, 1)
          const low = this.filtered(value, channel, 2), high = this.filtered(value, channel, 3)
          weighted += k * k; bass += low * low; presence += high * high
        }
      }
      while (this.peakCount && this.peakFrames[this.front] < this.frame - this.delayFrames) {
        this.front = (this.front + 1) % queueSize; this.peakCount--
      }
      while (this.peakCount && this.peaks[(this.back + queueSize - 1) % queueSize] <= peak) {
        this.back = (this.back + queueSize - 1) % queueSize; this.peakCount--
      }
      this.peaks[this.back] = peak; this.peakFrames[this.back] = this.frame
      this.back = (this.back + 1) % queueSize; this.peakCount++
      if (this.enabled) {
        this.referencePeak = Math.max(this.referencePeak, peak)
        this.powerSums[0] += weighted - this.powerWindow[0][this.powerAt]; this.powerWindow[0][this.powerAt] = weighted
        this.powerSums[1] += bass - this.powerWindow[1][this.powerAt]; this.powerWindow[1][this.powerAt] = bass
        this.powerSums[2] += presence - this.powerWindow[2][this.powerAt]; this.powerWindow[2][this.powerAt] = presence
        this.powerAt = (this.powerAt + 1) % this.powerWindow[0].length
        if (this.frame % 16 === 0) {
          // Conservative monitoring targets: weighted RMS, low-frequency guard,
          // and additional presence-band sensitivity. This is not a calibrated LUFS meter.
          const samples = this.powerWindow[0].length
          const ratio = Math.max(this.powerSums[0] / (samples * .0039810717),
            this.powerSums[1] / (samples * .01), this.powerSums[2] / (samples * .001024))
          this.referenceRatio = Math.max(this.referenceRatio, ratio)
          // Downward-only reference matching: hold the level for this clip instead
          // of raising it between events. Peaks and loudness impose total gain
          // ceilings; multiplying their gains applied the same reduction twice.
          this.target = Math.min(this.referenceRatio ** -.375,
            this.referencePeak > EAR_PROTECTION_PEAK_CEILING ? EAR_PROTECTION_PEAK_CEILING / this.referencePeak : 1)
        }
        this.levelGain += (this.target - this.levelGain) * this.levelAttack
        this.transitionGain += (this.levelGain - this.transitionGain) * this.bypassRelease
        const windowPeak = this.peaks[this.front]
        if (windowPeak >= this.heldPeak) { this.heldPeak = windowPeak; this.peakHold = this.peakHoldFrames }
        else if (this.peakHold > 0) this.peakHold--
        else this.heldPeak = windowPeak
        const peakTarget = this.heldPeak > EAR_PROTECTION_PEAK_CEILING
          ? EAR_PROTECTION_PEAK_CEILING / this.heldPeak : 1
        this.limiter += (peakTarget - this.limiter) * (peakTarget < this.limiter ? this.limiterAttack : this.limiterRelease)
        this.gain = Math.min(this.transitionGain, this.limiter)
      } else {
        this.gain += (1 - this.gain) * this.bypassRelease
        if (1 - this.gain < 1e-7) this.gain = 1
        this.transitionGain = this.gain
      }
      const readAt = (this.writeAt + 1) % size
      let outputPeak = 0
      for (let channel = 0; channel < this.channels; channel++) outputPeak = Math.max(outputPeak, Math.abs(this.ring[channel][readAt]))
      // Anticipation smooths reduction. This final shared guard also bounds the
      // first transient and ON transitions, even before the loudness envelope settles.
      if (this.enabled && outputPeak > EAR_PROTECTION_PEAK_CEILING)
        this.gain = Math.min(this.gain, EAR_PROTECTION_PEAK_CEILING / outputPeak)
      for (let channel = 0; channel < output.length; channel++)
        output[channel][i] = channel < this.channels ? this.ring[channel][readAt] * this.gain : 0
      this.writeAt = readAt; this.frame++
    }
  }
}
