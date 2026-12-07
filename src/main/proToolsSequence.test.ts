import { expect, it, vi } from 'vitest'
import { spotSequence } from './proToolsSequence'
import { ProToolsOperation } from './proToolsOperation'
import type { ProToolsTarget, ProToolsTransfer, ProToolsSequenceCursor } from '../shared/proTools'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { prepareProToolsTransfer } from './proToolsTransfer'

const sounds = Array.from({ length: 5 }, (_, index) => ({ id: index + 1, path: `/audio/${index}.wav`, filename: `${index}.wav`, channels: 2 }))
const target: ProToolsTarget = { name: 'FX', position: '900', selectionEnd: '1200', channels: 2, sampleRate: 48000, bitDepth: 24, token: 'capture' }
const transfer = (frames: number, clipRegion?: ProToolsTransfer['clipRegion']): ProToolsTransfer => ({
  id: 'prepared', folder: '/session/.slip-sound', files: [], sourceSampleRate: 48000, sourceChannels: 2, sourceChannelMask: 3,
  sourceIdentity: { bytes: 100, sha256: 'a'.repeat(64) }, startSample: 0, endSample: null, outputFrames: frames,
  profile: { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' }, clipRegion
})
const confirmed = { message: 'Placed', retryable: false }

it('chains five complete clips by actual rendered sample lengths and confirms each exactly once', async () => {
  const frames = [48001, 96000, 500, 1, 12345]
  const operation = new ProToolsOperation('batch', vi.fn())
  const actions = { prepare: vi.fn(async sound => transfer(frames[sound.id - 1])),
    place: vi.fn<Parameters<typeof spotSequence>[3]['place']>(async () => confirmed), confirmed: vi.fn() }
  const result = await spotSequence(sounds, target, operation, actions)
  expect(result).toMatchObject({ completed: 5, total: 5, retryable: false })
  expect(result.error).toBeUndefined()
  const cursors = actions.place.mock.calls.map(call => call[1])
  expect(cursors).toEqual([
    { position: '900', previous: undefined },
    { position: '48901', previous: { start: '900', end: '48901' } },
    { position: '144901', previous: { start: '48901', end: '144901' } },
    { position: '145401', previous: { start: '144901', end: '145401' } },
    { position: '145402', previous: { start: '145401', end: '145402' } }
  ])
  expect(actions.confirmed.mock.calls.map(call => call[0].id)).toEqual([1, 2, 3, 4, 5])
  expect(operation.cancel()).toBe(false)
})

it('retains exact large timeline coordinates and advances by placed region lengths rather than complete handles', async () => {
  const place = vi.fn<Parameters<typeof spotSequence>[3]['place']>(async () => confirmed)
  const result = await spotSequence(sounds.slice(0, 2), { ...target, position: '90071992547409930' }, new ProToolsOperation('batch', vi.fn()), {
    prepare: async () => transfer(96000, { startFrame: 100, endFrame: 133 }), place, confirmed: vi.fn()
  })
  expect(result.completed).toBe(2)
  expect(place.mock.calls.map(call => call[1].position)).toEqual(['90071992547409930', '90071992547409963'])
})

it('stops immediately on an uncertain item and never prepares, confirms or replays later items', async () => {
  const actions = { prepare: vi.fn(async () => transfer(48000)),
    place: vi.fn().mockResolvedValueOnce(confirmed).mockResolvedValueOnce({ error: 'Native timeout; check timeline', retryable: false }), confirmed: vi.fn() }
  const result = await spotSequence(sounds, target, new ProToolsOperation('batch', vi.fn()), actions)
  expect(result).toMatchObject({ completed: 1, total: 5, retryable: false, failedSourcePath: sounds[1].path })
  expect(result.error).toContain('1/5 clips confirmed')
  expect(actions.place).toHaveBeenCalledTimes(2)
  expect(actions.prepare).toHaveBeenCalledTimes(2)
  expect(actions.confirmed).toHaveBeenCalledTimes(1)
})

it('allows cancellation while preparing the next item and preserves the confirmed prefix', async () => {
  const operation = new ProToolsOperation('batch', vi.fn())
  const place = vi.fn(async () => confirmed), used = vi.fn()
  const result = await spotSequence(sounds, target, operation, {
    prepare: async sound => {
      if (sound.id === 2) { expect(operation.cancel()).toBe(true); operation.signal.throwIfAborted() }
      return transfer(48000)
    }, place, confirmed: used
  })
  expect(result).toMatchObject({ cancelled: true, completed: 1, total: 5, retryable: false })
  expect(place).toHaveBeenCalledTimes(1)
  expect(used).toHaveBeenCalledTimes(1)
})

it('does no preparation or placement when canceled before the sequence starts', async () => {
  const operation = new ProToolsOperation('batch', vi.fn())
  operation.cancel()
  const actions = { prepare: vi.fn(), place: vi.fn(), confirmed: vi.fn() }
  expect(await spotSequence(sounds, target, operation, actions)).toMatchObject({ cancelled: true, completed: 0, total: 5 })
  expect(actions.prepare).not.toHaveBeenCalled()
  expect(actions.place).not.toHaveBeenCalled()
})

it('refuses cancellation during a native handoff and reports partial preparation failures without replay', async () => {
  const operation = new ProToolsOperation('batch', vi.fn())
  const place = vi.fn(async () => { expect(operation.cancel()).toBe(false); return confirmed })
  const result = await spotSequence(sounds, target, operation, {
    prepare: async sound => { if (sound.id === 3) throw new Error('Disk full'); return transfer(48000) },
    place, confirmed: vi.fn()
  })
  expect(result).toMatchObject({ completed: 2, total: 5, retryable: false })
  expect(result.error).toContain('Disk full')
  expect(place).toHaveBeenCalledTimes(2)
})

it('never hands off invalid prepared durations and does not mark preparation as usage', async () => {
  const place = vi.fn(), used = vi.fn()
  const result = await spotSequence(sounds, target, new ProToolsOperation('batch', vi.fn()), {
    prepare: async () => transfer(0), place, confirmed: used
  })
  expect(result).toMatchObject({ completed: 0, retryable: true })
  expect(place).not.toHaveBeenCalled()
  expect(used).not.toHaveBeenCalled()
})

it('chains real varispeed/mono/gain renders and reuses the same verified media on a repeated sequence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'slip-sequence-'))
  try {
    const destination = join(root, 'Audio Files'); await mkdir(destination)
    const items = sounds.slice(0, 2).map((sound, index) => ({ ...sound, path: join(root, `source-${index}.wav`) }))
    for (const [index, sound] of items.entries()) {
      const frames = 2400 + index * 1200, bytes = Buffer.alloc(44 + frames * 4)
      bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8)
      bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22)
      bytes.writeUInt32LE(48000, 24); bytes.writeUInt32LE(192000, 28); bytes.writeUInt16LE(4, 32); bytes.writeUInt16LE(16, 34)
      bytes.write('data', 36); bytes.writeUInt32LE(frames * 4, 40)
      for (let frame = 0; frame < frames; frame++) {
        const value = Math.round(Math.sin(frame / 17) * 3000)
        bytes.writeInt16LE(value, 44 + frame * 4); bytes.writeInt16LE(value / 2, 46 + frame * 4)
      }
      await writeFile(sound.path, bytes)
    }
    const prepared: ProToolsTransfer[] = []
    const positions: string[] = []
    const actions = {
      prepare: async sound => {
        const result = await prepareProToolsTransfer({ sourcePath: sound.path, region: null, varispeed: .5, sumToMono: true,
          clipGainDb: -6, preserveHandles: true, profile: { sampleRate: 48000, bitDepth: 24, channels: 'split-mono' } }, destination)
        prepared.push(result); return result
      },
      place: async (_transfer: ProToolsTransfer, cursor: ProToolsSequenceCursor) => { positions.push(cursor.position); return confirmed },
      confirmed: vi.fn()
    }
    for (let pass = 0; pass < 2; pass++) expect((await spotSequence(items, { ...target, channels: 1 }, new ProToolsOperation(`real-${pass}`, vi.fn()), actions)).completed).toBe(2)
    expect(prepared.map(item => item.outputFrames)).toEqual([4800, 7200, 4800, 7200])
    expect(positions).toEqual(['900', '5700', '900', '5700'])
    expect(prepared[0].files).toEqual(prepared[2].files)
    expect(prepared[1].files).toEqual(prepared[3].files)
    expect(prepared.every(item => item.files.length === 1 && item.files[0].channels === 1)).toBe(true)
  } finally {
    expect(dirname(root)).toBe(tmpdir()); expect(basename(root).startsWith('slip-sequence-')).toBe(true)
    await rm(root, { recursive: true, force: true })
  }
}, 15000)
