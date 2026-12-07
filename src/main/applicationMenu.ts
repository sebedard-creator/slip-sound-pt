import { app, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { APP_NAME } from '../shared/appInfo'

export function configureMacPaste(contents: WebContents): void {
  if (process.platform !== 'darwin') return
  // Hidden native Edit roles can fail to dispatch paste on macOS. Use Chromium's
  // native edit command so clipboard events, selection, input and undo remain intact.
  contents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented || input.type !== 'keyDown' || !input.meta || input.control || input.key.toLowerCase() !== 'v') return
    const plain = input.alt && input.shift
    if (!plain && (input.alt || input.shift)) return
    event.preventDefault() // Also suppress the menu accelerator to avoid pasting twice.
    if (plain) contents.pasteAndMatchStyle()
    else contents.paste()
  })
}

export function configureApplicationMenu(): void {
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null)
    return
  }

  // macOS routes standard editing through native responder actions. Keep these
  // registered while hiding their menu, rather than replacing text-field behavior.
  const shortcuts: MenuItemConstructorOptions[] = ([
    { role: 'undo', accelerator: 'Command+Z' },
    { role: 'redo', accelerator: 'Command+Shift+Z' },
    { role: 'cut', accelerator: 'Command+X' },
    { role: 'copy', accelerator: 'Command+C' },
    { role: 'paste', accelerator: 'Command+V' },
    { role: 'pasteAndMatchStyle', accelerator: 'Command+Alt+Shift+V' },
    { role: 'selectAll', accelerator: 'Command+A' },
    { role: 'close', accelerator: 'Command+W' },
    { role: 'minimize', accelerator: 'Command+M' },
    { role: 'togglefullscreen', accelerator: 'Control+Command+F' }
  ] satisfies MenuItemConstructorOptions[]).map(item => ({ ...item, visible: false, acceleratorWorksWhenHidden: true }))

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: APP_NAME,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        {
          id: 'application-quit',
          label: `Quit ${APP_NAME}`,
          accelerator: 'Command+Q',
          enabled: true,
          // An explicit application action avoids inherited role/responder state
          // disabling Quit. app.quit() still runs the normal before-quit cleanup.
          click: () => app.quit()
        }
      ]
    },
    { label: 'Keyboard Shortcuts', visible: false, acceleratorWorksWhenHidden: true, submenu: shortcuts }
  ]))
}
