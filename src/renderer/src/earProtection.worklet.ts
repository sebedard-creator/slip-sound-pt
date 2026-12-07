import { EarProtectionDsp } from './earProtectionDsp'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class EarProtectionProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors(): { name: string; defaultValue: number; minValue: number; maxValue: number; automationRate: 'k-rate' }[] {
    return [{ name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }]
  }
  private readonly dsp: EarProtectionDsp
  private disposed = false
  private silentFrames = 0
  private idle = false
  constructor(options: { processorOptions: { channels: number } }) {
    super(options)
    this.dsp = new EarProtectionDsp(sampleRate, options.processorOptions.channels)
    this.port.onmessage = event => {
      if (event.data?.type === 'dispose') this.disposed = true
      if (event.data?.type === 'reset') { this.dsp.reset(); this.silentFrames = 0; this.idle = false }
      if (event.data?.type === 'flush') { this.dsp.flush(); this.silentFrames = 0; this.idle = false }
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean {
    if (this.disposed) return false
    const input = inputs[0] ?? [], output = outputs[0] ?? [], frames = output[0]?.length ?? 0
    this.dsp.setEnabled(parameters.enabled[0] >= .5)
    let audible = false
    for (let channel = 0; channel < input.length && !audible; channel++)
      for (let i = 0; i < input[channel].length; i++) if (input[channel][i] !== 0) { audible = true; break }
    this.silentFrames = audible ? 0 : this.silentFrames + frames
    if (this.silentFrames > this.dsp.delayFrames + frames) {
      if (!this.idle) this.dsp.flush()
      this.idle = true
      for (const channel of output) channel.fill(0)
    } else { this.idle = false; this.dsp.process(input, output) }
    return true
  }
}

registerProcessor('slip-sound-ear-protection', EarProtectionProcessor)
