import { app } from 'electron'
import { join } from 'path'
import { readFileSync, writeFileSync, existsSync } from 'fs'

interface Prefs {
  mcpEnabled?: boolean
  proToolsAsciiFilenames?: boolean
}

function storePath(): string {
  return join(app.getPath('userData'), 'prefs.json')
}

function load(): Prefs {
  const p = storePath()
  if (!existsSync(p)) return {}
  try {
    const prefs = JSON.parse(readFileSync(p, 'utf-8'))
    if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('Invalid preferences.')
    return prefs
  } catch {
    throw new Error('Saved preferences could not be read; existing data has been retained.')
  }
}

function save(prefs: Prefs): void {
  writeFileSync(storePath(), JSON.stringify(prefs, null, 2))
}

// Defaults to OFF — a local HTTP server that lets external tools read/write
// your library shouldn't just turn itself on without the user opting in
// from Settings first.
export function getMcpEnabled(): boolean {
  // Temporarily disabled in this build, including previously enabled profiles.
  return false
}

export function setMcpEnabled(enabled: boolean): void {
  if (enabled) throw new Error('The MCP server is temporarily disabled.')
  const prefs = load()
  prefs.mcpEnabled = enabled
  save(prefs)
}

export function getProToolsAsciiFilenames(): boolean {
  return load().proToolsAsciiFilenames === true
}

export function setProToolsAsciiFilenames(enabled: boolean): boolean {
  if (typeof enabled !== 'boolean') throw new Error('Choose whether to simplify Pro Tools filenames.')
  const prefs = load()
  prefs.proToolsAsciiFilenames = enabled
  save(prefs)
  return enabled
}
