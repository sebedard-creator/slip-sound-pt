import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import solidPlugin from 'vite-plugin-solid'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import { timeStretchPlugin } from './build/timeStretchPlugin'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          catalogQuery: resolve('src/main/catalogQuery.ts'),
          similarityWorker: resolve('src/main/similarityWorker.ts'),
          timeStretchWorker: resolve('src/main/timeStretchWorker.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    optimizeDeps: { exclude: ['signalsmith-stretch-js/worklet', 'signalsmith-processor-source'] },
    worker: { plugins: () => [timeStretchPlugin()] },
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src'),
        'signalsmith-processor-source': resolve(
          'node_modules/signalsmith-stretch-js/dist/worklet/SignalsmithStretch.mjs'
        )
      }
    },
    plugins: [timeStretchPlugin(), tailwindcss(), solidPlugin()]
  }
})
