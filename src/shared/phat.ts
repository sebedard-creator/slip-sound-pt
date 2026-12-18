// The same zero-lookahead processor runs in the preview worklet and the Spot worker.
export class Phat {
  private readonly low = new Float64Array(32)
  private readonly mid = new Float64Array(32)
  private readonly bass: number
  private readonly treble: number
  private readonly attack: number
  private readonly release: number
  private readonly step: number
  private envelope = 0
  private mix: number
  private target: number

  constructor(rate: number, enabled = true) {
    const pole = (hz: number): number => 1 - Math.exp(-2 * Math.PI * hz / rate)
    this.bass = pole(205)
    this.treble = pole(3400)
    this.attack = 1 - Math.exp(-1 / (rate * 0.006))
    this.release = 1 - Math.exp(-1 / (rate * 0.105))
    this.step = 1 / (rate * 0.008)
    this.mix = this.target = Number(enabled)
  }

  enable(enabled: boolean): void { this.target = Number(enabled) }

  reset(): void {
    this.low.fill(0)
    this.mid.fill(0)
    this.envelope = 0
    this.mix = this.target
  }

  process(input: Float32Array[], output = input): void {
    if (!input.length) return
    if (!this.mix && !this.target) {
      if (input !== output) for (let c = 0; c < input.length; c++) output[c].set(input[c])
      return
    }
    for (let f = 0; f < input[0].length; f++) {
      // Link the detector across channels to preserve the stereo image.
      let peak = 0
      for (let c = 0; c < input.length; c++) peak = Math.max(peak, Math.abs(input[c][f]))
      this.envelope += (peak - this.envelope) * (peak > this.envelope ? this.attack : this.release)
      const drive = 7.5 * Math.pow(0.09 / Math.max(0.09, this.envelope), 0.73)
      this.mix += Math.max(-this.step, Math.min(this.step, this.target - this.mix))
      for (let c = 0; c < input.length; c++) {
        const x = input[c][f]
        this.low[c] += this.bass * (x - this.low[c])
        this.mid[c] += this.treble * (x - this.mid[c])
        const body = x + 0.85 * this.low[c]
        const air = x - this.mid[c]
        // Keep the transient in parallel with the compressed, driven body.
        const wet = 0.97 * Math.tanh(0.68 * x + 0.48 * Math.tanh(drive * body) + 0.21 * Math.tanh(4 * air))
        output[c][f] = x + this.mix * (wet - x)
      }
    }
    if (!this.mix) this.reset()
  }
}
