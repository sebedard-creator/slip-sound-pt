import { Phat } from '../../shared/phat'

declare const sampleRate: number
declare class AudioWorkletProcessor { readonly port: MessagePort; constructor(options?: unknown) }
declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void

class PhatProcessor extends AudioWorkletProcessor {
  private readonly dsp: Phat
  private channels = 0
  constructor(options: { processorOptions: { enabled: boolean } }) {
    super(options)
    this.dsp = new Phat(sampleRate, options.processorOptions.enabled)
    this.port.onmessage = ({ data }) => {
      if (data === 'reset') this.dsp.reset()
      else this.dsp.enable(data === true)
    }
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]
    if (this.channels !== input.length && this.channels) {
      this.dsp.reset()
    }
    this.channels = input.length
    if (input.length) this.dsp.process(input, outputs[0])
    return true
  }
}
registerProcessor('slip-phat', PhatProcessor)
