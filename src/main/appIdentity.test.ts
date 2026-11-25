import { app } from 'electron'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { configureApplicationIdentity } from './appIdentity'
import { APP_NAME } from '../shared/appInfo'

vi.mock('electron', () => ({ app: { commandLine: { getSwitchValue: vi.fn() },
  getPath: vi.fn(), getAppPath: vi.fn(), setPath: vi.fn(), setName: vi.fn(), isPackaged: true } }))

let root: string
beforeEach(() => {
  vi.clearAllMocks()
  root = mkdtempSync(join(tmpdir(), 'slip-identity-'))
  vi.mocked(app.getPath).mockReturnValue(root)
  vi.mocked(app.getAppPath).mockReturnValue(root)
  vi.mocked(app.commandLine.getSwitchValue).mockReturnValue('')
})
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

it.each([
  ['darwin', true, 'Slip Sound Beta', 'slip-sound-beta'],
  ['darwin', true, 'Slip Sound', 'slip-sound'], ['darwin', false, 'Slip Sound', 'slip-sound'],
  ['win32', true, 'Slip Sound', 'slip-sound'], ['linux', true, 'Slip Sound', 'slip-sound']
])('preserves the existing %s profile (packaged=%s) when changing the visible name', (platform, packaged, name, packageName) => {
  vi.stubGlobal('process', { ...process, platform })
  Object.defineProperty(app, 'isPackaged', { value: packaged, configurable: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: packageName }))
  const profile = join(root, String(name))
  mkdirSync(join(profile, 'catalogs'), { recursive: true })
  writeFileSync(join(profile, 'catalogs', 'existing.sqlite'), 'existing catalog')
  writeFileSync(join(profile, 'prefs.json'), '{"mcpEnabled":false}')
  configureApplicationIdentity()
  expect(app.setPath).toHaveBeenCalledWith('userData', profile)
  expect(app.setPath).toHaveBeenCalledWith('sessionData', profile)
  expect(app.setName).toHaveBeenCalledWith(APP_NAME)
  expect(readFileSync(join(profile, 'catalogs', 'existing.sqlite'), 'utf8')).toBe('existing catalog')
  expect(readFileSync(join(profile, 'prefs.json'), 'utf8')).toBe('{"mcpEnabled":false}')
})

it('keeps an explicitly isolated profile instead of opening production data', () => {
  const isolated = join(root, 'isolated-profile')
  vi.mocked(app.commandLine.getSwitchValue).mockReturnValue(isolated)
  configureApplicationIdentity()
  expect(app.setPath).toHaveBeenCalledWith('userData', isolated)
  expect(app.setPath).toHaveBeenCalledWith('sessionData', isolated)
  expect(app.getPath).not.toHaveBeenCalled()
})
