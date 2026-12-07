import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import solidPlugin from 'vite-plugin-solid'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { input: {
      index: resolve('src/main/index.ts'),
      catalogQuery: resolve('src/main/catalogQuery.ts'),
      similarityWorker: resolve('src/main/similarityWorker.ts')
    } } }
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [
      tailwindcss(),
      solidPlugin()
    ]
  }
})
