import { impulse, type Verb } from '../../shared/verb'

// Parallel wet return. One independent convolution per channel, in the same
// order as the offline renderer. Never allow Web Audio to upmix a mono clip.
export class VerbPreview {
  private version = 0
  private route?: () => void
  private loading?: { key: string; task: Promise<void> }
  private buffers = new Map<string, AudioBuffer[]>()

  clear(): void {
    this.version++
    this.loading = undefined
    this.route?.()
    this.route = undefined
  }

  async set(input: GainNode, output: GainNode, channels: number, preset?: Verb): Promise<void> {
    if (!preset) { this.clear(); return }
    const key = preset + ':' + channels
    if (this.loading?.key === key) return this.loading.task
    this.clear()
    const version = this.version
    const context = input.context
    const task = (async () => {
      const cacheKey = preset + (channels === 1 ? '-mono' : '-stereo')
      let buffers = this.buffers.get(cacheKey)
      if (!buffers) {
        const ir = await impulse(preset, context.sampleRate, channels === 1)
        if (version !== this.version) return
        buffers = ir.map(side => {
          const buffer = context.createBuffer(1, side.length, context.sampleRate)
          buffer.getChannelData(0).set(side)
          return buffer
        })
        this.buffers.set(cacheKey, buffers)
      }
      const splitter = context.createChannelSplitter(channels)
      const merger = context.createChannelMerger(channels)
      const nodes: ConvolverNode[] = []
      for (let i = 0; i < channels; i++) {
        const node = context.createConvolver()
        node.normalize = false
        node.channelCount = 1
        node.channelCountMode = 'explicit'
        node.buffer = buffers[i % buffers.length]
        splitter.connect(node, i)
        node.connect(merger, 0, i)
        nodes.push(node)
      }
      merger.connect(output)
      input.connect(splitter)
      this.route = () => {
        input.disconnect(splitter)
        splitter.disconnect()
        for (const node of nodes) node.disconnect()
        merger.disconnect()
      }
    })()
    this.loading = { key, task }
    try { await task }
    catch (error) {
      if (this.version === version) { this.clear(); throw error }
    }
  }
}
