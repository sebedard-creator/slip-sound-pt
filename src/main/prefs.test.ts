import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
const state = vi.hoisted(() => ({ folder: '' }))
vi.mock('electron', () => ({ app: { getPath: () => state.folder } }))
import { getMcpEnabled, setMcpEnabled, getProToolsAsciiFilenames, setProToolsAsciiFilenames } from './prefs'
beforeEach(async () => { state.folder = await mkdtemp(join(tmpdir(), 'slip-mcp-prefs-')) })
afterEach(async () => {
  expect(dirname(state.folder)).toBe(tmpdir()); expect(basename(state.folder).startsWith('slip-mcp-prefs-')).toBe(true)
  await rm(state.folder, { recursive: true, force: true })
})
it('keeps previously enabled profiles off and rejects re-enabling this build', async () => {
  await writeFile(join(state.folder, 'prefs.json'), JSON.stringify({ mcpEnabled: true, retain: 'other setting' }))
  expect(getMcpEnabled()).toBe(false)
  expect(() => setMcpEnabled(true)).toThrow('temporarily disabled')
  setMcpEnabled(false)
  expect(JSON.parse(await readFile(join(state.folder, 'prefs.json'), 'utf8'))).toEqual({ mcpEnabled: false, retain: 'other setting' })
})
it('defaults filename cleanup off and persists both choices while preserving existing settings', async () => {
  expect(getProToolsAsciiFilenames()).toBe(false)
  await writeFile(join(state.folder, 'prefs.json'), JSON.stringify({ mcpEnabled: false, retain: 'existing' }))
  for (const enabled of [true, false]) {
    expect(setProToolsAsciiFilenames(enabled)).toBe(enabled)
    expect(getProToolsAsciiFilenames()).toBe(enabled)
    expect(JSON.parse(await readFile(join(state.folder, 'prefs.json'), 'utf8')))
      .toEqual({ mcpEnabled: false, retain: 'existing', proToolsAsciiFilenames: enabled })
  }
})
it('rejects invalid filename choices without writing preferences', async () => {
  const original = '{"retain":"existing"}'
  await writeFile(join(state.folder, 'prefs.json'), original)
  expect(() => setProToolsAsciiFilenames('true' as unknown as boolean)).toThrow('simplify')
  expect(await readFile(join(state.folder, 'prefs.json'), 'utf8')).toBe(original)
})
it('retains malformed preferences when filename cleanup cannot be read or saved', async () => {
  await writeFile(join(state.folder, 'prefs.json'), '{broken')
  expect(() => getProToolsAsciiFilenames()).toThrow('retained')
  expect(() => setProToolsAsciiFilenames(true)).toThrow('retained')
  expect(await readFile(join(state.folder, 'prefs.json'), 'utf8')).toBe('{broken')
})
it('does not overwrite malformed preferences while leaving the server disabled', async () => {
  await writeFile(join(state.folder, 'prefs.json'), '{broken')
  expect(getMcpEnabled()).toBe(false)
  expect(() => setMcpEnabled(false)).toThrow('retained')
  expect(await readFile(join(state.folder, 'prefs.json'), 'utf8')).toBe('{broken')
})
it.each([false, true])('preserves the obsolete similarity preference (%s) and other settings when updating MCP', async previous => {
  const before = { mcpEnabled: false, retain: 'existing', similarityEnabled: previous }
  await writeFile(join(state.folder, 'prefs.json'), JSON.stringify(before))
  setMcpEnabled(false)
  expect(JSON.parse(await readFile(join(state.folder, 'prefs.json'), 'utf8'))).toEqual(before)
})
it.each(['{broken', 'null', '[]'])('retains invalid preference data %s when changing MCP settings fails', async bytes => {
  await writeFile(join(state.folder, 'prefs.json'), bytes)
  expect(() => setMcpEnabled(false)).toThrow('retained')
  expect(await readFile(join(state.folder, 'prefs.json'), 'utf8')).toBe(bytes)
})
