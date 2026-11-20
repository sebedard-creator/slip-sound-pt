import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readMediaNameFields } from './mediaNaming'
import { exportNamedAudio } from './export'
import { prepareProToolsTransfer } from './proToolsTransfer'

const state = { root: '' }
let sourcePath: string
let original: Buffer
beforeEach(async () => {
  state.root = await mkdtemp(join(tmpdir(), 'slip-media-names-'))
  sourcePath = join(state.root, 'unrelated-original.wav')
  const chunk = (id: string, data: Buffer) => {
    const header = Buffer.alloc(8)
    header.write(id)
    header.writeUInt32LE(data.length, 4)
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
  }
  const format = Buffer.alloc(16)
  format.writeUInt16LE(1)
  format.writeUInt16LE(2, 2)
  format.writeUInt32LE(48000, 4)
  format.writeUInt32LE(192000, 8)
  format.writeUInt16LE(4, 12)
  format.writeUInt16LE(16, 14)
  const bext = Buffer.alloc(602)
  bext.write('Quiet stream')
  const xml = Buffer.from(
    '<BWFXML><USER><CATEGORY>Water</CATEGORY><LIBRARY>Nature</LIBRARY><SOURCE>Recorder A</SOURCE></USER></BWFXML>'
  )
  const audio = Buffer.alloc(4800 * 4)
  for (let i = 0; i < 4800; i++) {
    audio.writeInt16LE(i, i * 4)
    audio.writeInt16LE(-i, i * 4 + 2)
  }
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    chunk('fmt ', format),
    chunk('bext', bext),
    chunk('iXML', xml),
    chunk('data', audio)
  ])
  const header = Buffer.alloc(8)
  header.write('RIFF')
  header.writeUInt32LE(body.length, 4)
  original = Buffer.concat([header, body])
  await writeFile(sourcePath, original)
})
afterEach(async () => {
  await rm(state.root, { recursive: true, force: true })
})

const named = /^Quiet stream_Water_Nature_Recorder A(?:__vs[\d.]+)?_[a-f0-9]{12}(?:\.[LR])?\.wav$/

it('reads real BWF/iXML metadata and uses it for ordinary and inherited derived exports', async () => {
  const fields = await readMediaNameFields(sourcePath)
  expect(fields).toMatchObject({
    description: 'Quiet stream',
    category: 'Water',
    library: 'Nature',
    source: 'Recorder A'
  })
  const destination = join(state.root, 'exports')
  await mkdir(destination)
  const params = { sourcePath, format: 'wav' as const, sampleRate: 48000, bitDepth: 16 as const }
  const first = await exportNamedAudio(params, destination)
  const second = await exportNamedAudio(
    { ...params, sourcePath: first, varispeed: 2 },
    destination,
    fields
  )
  expect(basename(first)).toMatch(named)
  expect(basename(second)).toMatch(named)
  expect(first).not.toBe(second)
  expect((await readdir(destination)).sort()).toEqual([basename(first), basename(second)].sort())
  expect(await readFile(sourcePath)).toEqual(original)
})

it('retains metadata names and full handles when preparing split mono for Pro Tools', async () => {
  const transfer = await prepareProToolsTransfer(
    {
      sourcePath,
      region: { start: 0.02, end: 0.06 },
      preserveHandles: true,
      profile: { sampleRate: 48000, bitDepth: 16, channels: 'split-mono' }
    },
    state.root
  )
  expect(basename(transfer.files[0].path)).toMatch(named)
  const split = transfer
  expect(split.files).toHaveLength(2)
  for (const file of split.files) expect(basename(file.path)).toMatch(named)
  expect(split.clipRegion).toEqual({ startFrame: 960, endFrame: 2880 })
  expect(split.outputFrames).toBe(4800)
  expect(await readFile(sourcePath)).toEqual(original)
})
