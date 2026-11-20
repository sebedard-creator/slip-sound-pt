import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getSessionAudioFolder } from './proToolsSession'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'slip-session-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('uses the open saved session folder, including spaces and Unicode, and creates Audio Files if needed', async () => {
  const folder = join(root, 'Séance avec espaces')
  await mkdir(folder)
  const session = join(folder, 'Film.ptx')
  await writeFile(session, 'session')
  const destination = await getSessionAudioFolder(session)
  expect(isAbsolute(destination)).toBe(true)
  expect(destination.replaceAll('\\', '/').normalize('NFC')).toMatch(/Séance avec espaces\/Audio Files$/)
  expect(await getSessionAudioFolder(session)).toBe(destination)
  expect(await readFile(session, 'utf8')).toBe('session')
})

it('preserves existing session audio and refuses an unsaved or missing session', async () => {
  const session = join(root, 'Film.ptx')
  const audio = join(root, 'Audio Files')
  await writeFile(session, 'session')
  await mkdir(audio)
  await writeFile(join(audio, 'keep.wav'), 'original audio')
  await getSessionAudioFolder(session)
  expect(await readFile(join(audio, 'keep.wav'), 'utf8')).toBe('original audio')
  const before = (await readdir(root)).sort()
  await expect(getSessionAudioFolder(join(root, 'Missing.ptx'))).rejects.toThrow('Save the open')
  await expect(getSessionAudioFolder('relative.ptx')).rejects.toThrow('Save the open')
  expect((await readdir(root)).sort()).toEqual(before)
})

it('does not replace a regular file named Audio Files', async () => {
  const session = join(root, 'Film.ptx')
  await writeFile(session, 'session')
  await writeFile(join(root, 'Audio Files'), 'keep this file')
  await expect(getSessionAudioFolder(session)).rejects.toThrow('not a folder')
  expect(await readFile(join(root, 'Audio Files'), 'utf8')).toBe('keep this file')
})
