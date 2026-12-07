import { app, dialog } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import { configureApplicationShutdown } from './applicationShutdown'

const state = vi.hoisted(() => ({ beforeQuit: undefined as ((event: { preventDefault(): void }) => void) | undefined }))
vi.mock('electron', () => ({
  app: { on: vi.fn((_name, listener) => { state.beforeQuit = listener }), quit: vi.fn() },
  dialog: { showErrorBox: vi.fn() }
}))
beforeEach(() => { vi.clearAllMocks(); state.beforeQuit = undefined })
function quit(): { preventDefault: ReturnType<typeof vi.fn> } {
  const event = { preventDefault: vi.fn() }; state.beforeQuit!(event); return event
}

it('prevents Electron from exiting until asynchronous shutdown finishes, then permits the final quit', async () => {
  let release!: () => void
  const cleanup = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
  const isQuitting = configureApplicationShutdown(cleanup)
  expect(isQuitting()).toBe(false)
  expect(quit().preventDefault).toHaveBeenCalledOnce()
  expect(isQuitting()).toBe(true)
  await Promise.resolve()
  expect(cleanup).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  release()
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce())
  expect(quit().preventDefault).not.toHaveBeenCalled()
  expect(cleanup).toHaveBeenCalledOnce()
  expect(dialog.showErrorBox).not.toHaveBeenCalled()
})

it('shares shutdown across repeated quit requests while native inference is still draining', async () => {
  let release!: () => void
  const cleanup = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
  configureApplicationShutdown(cleanup)
  for (let i = 0; i < 5; i++) expect(quit().preventDefault).toHaveBeenCalledOnce()
  await Promise.resolve()
  expect(cleanup).toHaveBeenCalledOnce()
  expect(app.quit).not.toHaveBeenCalled()
  release()
  await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce())
})

it.each([false, true])('keeps the process open on shutdown failure and allows a retry (synchronous=%s)', async synchronous => {
  const failure = new Error('Native work could not stop')
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const cleanup = vi.fn(() => Promise.resolve())
    if (synchronous) cleanup.mockImplementationOnce(() => { throw failure })
    else cleanup.mockRejectedValueOnce(failure)
    const isQuitting = configureApplicationShutdown(cleanup)
    quit()
    await vi.waitFor(() => expect(dialog.showErrorBox).toHaveBeenCalledOnce())
    expect(app.quit).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith('Could not finish application shutdown', failure)
    expect(isQuitting()).toBe(false)
    expect(quit().preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce())
    expect(cleanup).toHaveBeenCalledTimes(2)
  } finally { log.mockRestore() }
})
