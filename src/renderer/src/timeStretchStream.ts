import type { SignalsmithStretchNode } from 'signalsmith-stretch-js/worklet'
import processorUrl from './timeStretch.worklet?worker&url'

const modules = new WeakMap<BaseAudioContext, Promise<void>>()

export async function createTimeStretchNode(
  context: AudioContext,
  channels: number
): Promise<SignalsmithStretchNode> {
  if (!Number.isInteger(channels) || channels < 1 || channels > 32)
    throw new Error('Unsupported TCE channel count.')
  let ready = modules.get(context)
  if (!ready) {
    ready = context.audioWorklet.addModule(processorUrl)
    modules.set(context, ready)
    void ready.catch(() => modules.delete(context))
  }
  await ready
  const { createSignalsmithStretchNode } = await import('signalsmith-stretch-js/worklet')
  // The processor expects inputList[0] even in its buffered playback mode.
  // Leave one disconnected input so Web Audio supplies an empty channel array.
  const pending = createSignalsmithStretchNode(context, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [channels],
    channelCount: channels,
    channelCountMode: 'explicit',
    channelInterpretation: 'discrete'
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  void pending.then(
    (node) => {
      if (expired) {
        node.disconnect()
        node.port.close()
      }
    },
    () => {}
  )
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          expired = true
          reject(new Error('Time Compress/Expand audio processor could not start.'))
        }, 15000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
