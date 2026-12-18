import { monoMixGain } from '../../shared/mono'

// Route discrete channels explicitly: Web Audio's speaker downmix otherwise
// weights surround channels differently and may omit LFE.
export function connectPreviewOutput(source: AudioNode, output: AudioNode, sumToMono: boolean,
  channels = (source as AudioBufferSourceNode).buffer!.numberOfChannels): () => void {
  if (!sumToMono || channels === 1) {
    source.connect(output)
    return () => source.disconnect()
  }
  const context = source.context
  const splitter = context.createChannelSplitter(channels)
  const mono = context.createGain()
  mono.channelCount = 1
  mono.channelCountMode = 'explicit'
  mono.channelInterpretation = 'discrete'
  mono.gain.value = monoMixGain(channels)
  source.connect(splitter)
  for (let i = 0; i < channels; i++) splitter.connect(mono, i, 0)
  mono.connect(output)
  return () => { source.disconnect(); splitter.disconnect(); mono.disconnect() }
}
