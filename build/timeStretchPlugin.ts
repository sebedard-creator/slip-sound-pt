import type { Plugin } from 'vite'

// signalsmith-stretch-js 0.2.0's bundled buffer reader advances the buffer's
// origin by the copied count instead of advancing its read cursor. With more
// than one queued buffer, it reads the next buffer at the wrong offset and can
// overflow the DSP window. Keep this narrow correction beside build ownership;
// fail loudly if a dependency update changes the code it applies to.
export function timeStretchPlugin(): Plugin {
  return {
    name: 'signalsmith-buffer-cursor',
    enforce: 'pre',
    transform(code, id) {
      if (
        !id
          .replaceAll('\\', '/')
          .split('?')[0]
          .endsWith('/signalsmith-stretch-js/dist/worklet/SignalsmithStretch.mjs')
      )
        return
      const marker = 'audioSamples += count;'
      if (
        code.split(marker).length !== 2 ||
        !code.includes('let bufferEnd = audioSamples + audioBuffer[0].length;')
      )
        throw new Error(
          'Signalsmith worklet changed: review its buffered audio cursor before updating.'
        )
      return {
        code: code.replace(marker, 'inputSamples += count;\n\t\t\t\t\t\taudioSamples = bufferEnd;'),
        map: null
      }
    }
  }
}
