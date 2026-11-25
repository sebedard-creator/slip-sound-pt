import { app } from 'electron'
import { mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { APP_NAME } from '../shared/appInfo'

export function configureApplicationIdentity(): void {
  // Branding must not move catalogs, preferences or Chromium Local Storage.
  // Keep explicit isolated profiles (including release verification) isolated.
  const override = app.commandLine.getSwitchValue('user-data-dir')
  let legacyName = 'Slip Sound'
  if (!override && process.platform === 'darwin' && app.isPackaged) {
    // The Monterey packager retains this internal package name. Generic builds
    // used the ordinary Slip Sound profile, even on macOS.
    const metadata = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'))
    if (metadata.name === 'slip-sound-beta') legacyName = 'Slip Sound Beta'
  }
  const profile = override ? resolve(override) : join(app.getPath('appData'), legacyName)
  mkdirSync(profile, { recursive: true })
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  app.setName(APP_NAME)
}
