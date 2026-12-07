import { app, dialog } from 'electron'
import { APP_NAME } from '../shared/appInfo'

// Electron does not await promises returned by before-quit listeners. Keep the
// first quit canceled until native work and its saved progress have drained.
export function configureApplicationShutdown(cleanup: () => Promise<void>): () => boolean {
  let quitting = false, ready = false
  app.on('before-quit', event => {
    if (ready) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void Promise.resolve().then(cleanup).then(() => {
      ready = true
      app.quit()
    }, error => {
      quitting = false
      console.error('Could not finish application shutdown', error)
      dialog.showErrorBox('Could not quit safely',
        `${APP_NAME} stayed open because background work could not finish shutting down.\n\n${error instanceof Error ? error.message : String(error)}`)
    })
  })
  return () => quitting
}
