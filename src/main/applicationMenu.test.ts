import { app, Menu, type MenuItemConstructorOptions, type WebContents, type Input } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configureApplicationMenu, configureMacPaste } from './applicationMenu'
import { APP_NAME } from '../shared/appInfo'

vi.mock('electron', () => ({
  app: { quit: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(() => ({ native: true })), setApplicationMenu: vi.fn() }
}))

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals() })

function onMac(): MenuItemConstructorOptions[] {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  configureApplicationMenu()
  return vi.mocked(Menu.buildFromTemplate).mock.calls[0][0] as MenuItemConstructorOptions[]
}

it('keeps only the application menu visible on macOS and installs it explicitly', () => {
  const template = onMac()
  expect(template.filter(item => item.visible !== false).map(item => item.label)).toEqual([APP_NAME])
  expect(template.some(item => item.visible !== false && ['File', 'Edit', 'View', 'Window', 'Help'].includes(item.label ?? ''))).toBe(false)
  expect(Menu.setApplicationMenu).toHaveBeenCalledWith(vi.mocked(Menu.buildFromTemplate).mock.results[0].value)
  expect(app.quit).not.toHaveBeenCalled()
})

it('keeps Quit enabled and binds Command+Q directly to normal application termination', () => {
  const template = onMac()
  const items = template[0].submenu as MenuItemConstructorOptions[]
  const quit = items.find(item => item.id === 'application-quit')!
  expect(quit).toMatchObject({ label: `Quit ${APP_NAME}`, enabled: true, accelerator: 'Command+Q' })
  // A role would override the explicit click handler and reintroduce native validation.
  expect(quit.role).toBeUndefined()
  quit.click!({} as never, undefined, {} as never)
  expect(app.quit).toHaveBeenCalledOnce()
})

it('retains hidden native editing and window accelerators without replacing their responder roles', () => {
  const template = onMac()
  const hidden = template.find(item => item.visible === false)!
  expect(hidden.acceleratorWorksWhenHidden).toBe(true)
  const shortcuts = hidden.submenu as MenuItemConstructorOptions[]
  for (const [role, accelerator] of [
    ['undo', 'Command+Z'], ['redo', 'Command+Shift+Z'], ['cut', 'Command+X'],
    ['copy', 'Command+C'], ['paste', 'Command+V'], ['pasteAndMatchStyle', 'Command+Alt+Shift+V'],
    ['selectAll', 'Command+A'], ['close', 'Command+W'], ['minimize', 'Command+M'],
    ['togglefullscreen', 'Control+Command+F']
  ]) {
    expect(shortcuts.find(item => item.role === role)).toMatchObject({
      accelerator, visible: false, acceleratorWorksWhenHidden: true
    })
  }
})

it.each(['win32', 'linux'])('suppresses the default menu on %s without affecting the renderer toolbar', platform => {
  vi.stubGlobal('process', { ...process, platform })
  configureApplicationMenu()
  expect(Menu.setApplicationMenu).toHaveBeenCalledWith(null)
  expect(Menu.buildFromTemplate).not.toHaveBeenCalled()
  expect(app.quit).not.toHaveBeenCalled()
})

function pasteWindow(platform = 'darwin'): {
  contents: { on: ReturnType<typeof vi.fn>; paste: ReturnType<typeof vi.fn>; pasteAndMatchStyle: ReturnType<typeof vi.fn> }
  press: (input: Partial<Input>, alreadyHandled?: boolean) => { defaultPrevented: boolean; preventDefault: ReturnType<typeof vi.fn> }
} {
  vi.stubGlobal('process', { ...process, platform })
  const contents = { on: vi.fn(), paste: vi.fn(), pasteAndMatchStyle: vi.fn() }
  configureMacPaste(contents as unknown as WebContents)
  return { contents, press: (input, alreadyHandled = false) => {
    const event = { defaultPrevented: alreadyHandled, preventDefault: vi.fn(() => { event.defaultPrevented = true }) }
    for (const [, callback] of contents.on.mock.calls) callback(event, { type: 'keyDown', key: 'v', meta: true, control: false,
      alt: false, shift: false, ...input })
    return event
  } }
}

it('routes manual or automated Command+V through native paste once, before hidden menu dispatch', () => {
  const { contents, press } = pasteWindow()
  expect(contents.on).toHaveBeenCalledWith('before-input-event', expect.any(Function))
  const event = press({ key: 'V' })
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(contents.paste).toHaveBeenCalledOnce()
  expect(contents.pasteAndMatchStyle).not.toHaveBeenCalled()
  press({ type: 'keyUp' })
  expect(contents.paste).toHaveBeenCalledOnce()
})

it('keeps the configured native paste-and-match-style shortcut', () => {
  const { contents, press } = pasteWindow()
  expect(press({ alt: true, shift: true }).defaultPrevented).toBe(true)
  expect(contents.pasteAndMatchStyle).toHaveBeenCalledOnce()
  expect(contents.paste).not.toHaveBeenCalled()
})

it.each([{ meta: false }, { control: true }, { alt: true }, { shift: true }, { key: 'f' }, { key: 'b' }, { key: '1' }])(
  'leaves typing and other shortcuts unchanged: %j', input => {
    const { contents, press } = pasteWindow()
    expect(press(input).defaultPrevented).toBe(false)
    expect(contents.paste).not.toHaveBeenCalled()
    expect(contents.pasteAndMatchStyle).not.toHaveBeenCalled()
  })

it('does not repeat a paste when the input event is already handled', () => {
  const { contents, press } = pasteWindow()
  expect(press({}, true).preventDefault).not.toHaveBeenCalled()
  expect(contents.paste).not.toHaveBeenCalled()
  configureMacPaste(contents as unknown as WebContents)
  press({})
  expect(contents.paste).toHaveBeenCalledOnce()
})

it.each(['win32', 'linux'])('keeps platform-native clipboard shortcuts untouched on %s', platform => {
  const { contents } = pasteWindow(platform)
  expect(contents.on).not.toHaveBeenCalled()
})
