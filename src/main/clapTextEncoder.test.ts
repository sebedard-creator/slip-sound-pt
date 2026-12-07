import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const state = vi.hoisted(() => ({ create: vi.fn(), run: vi.fn() }))
vi.mock('onnxruntime-node', async importOriginal => {
  const actual = await importOriginal<typeof import('onnxruntime-node')>()
  const runtime = ('default' in actual ? actual.default as typeof actual : undefined) ?? actual
  const InferenceSession = { ...runtime.InferenceSession, create: state.create }
  return { ...actual, InferenceSession, default: { ...runtime, InferenceSession } }
})
import { loadClapTextEncoder } from './clapTextEncoder'

const folders: string[] = []
beforeEach(() => {
  vi.clearAllMocks()
  const vector = new Float32Array(512); vector[0] = 1
  state.run.mockResolvedValue({ text_embeds: { data: vector } })
  // The pinned export has no attention_mask input: every supplied ID is visible.
  state.create.mockResolvedValue({ inputNames: ['input_ids'], run: state.run })
})
afterEach(async () => {
  for (const folder of folders.splice(0)) {
    expect(dirname(folder)).toBe(tmpdir()); expect(basename(folder).startsWith('slip-clap-text-')).toBe(true)
    await rm(folder, { recursive: true, force: true })
  }
})
async function encoder(): ReturnType<typeof loadClapTextEncoder> {
  const root = await mkdtemp(join(tmpdir(), 'slip-clap-text-')); folders.push(root)
  await writeFile(join(root, 'tokenizer.json'), JSON.stringify({
    version: '1.0', normalizer: null, pre_tokenizer: { type: 'Whitespace' }, decoder: null,
    added_tokens: [
      { id: 0, content: '<s>', special: true }, { id: 1, content: '<pad>', special: true },
      { id: 2, content: '</s>', special: true }, { id: 3, content: '<unk>', special: true }
    ],
    post_processor: { type: 'RobertaProcessing', sep: ['</s>', 2], cls: ['<s>', 0], trim_offsets: false, add_prefix_space: false },
    model: { type: 'WordLevel', vocab: { '<s>': 0, '<pad>': 1, '</s>': 2, '<unk>': 3, front: 4, door: 5,
      This: 6, is: 7, a: 8, sound: 9, of: 10, '.': 11 }, unk_token: '<unk>' }
  }))
  await writeFile(join(root, 'tokenizer_config.json'), JSON.stringify({
    model_max_length: 512, pad_token: '<pad>', unk_token: '<unk>', bos_token: '<s>', eos_token: '</s>'
  }))
  return loadClapTextEncoder(root)
}

it('encodes the sound-caption context and description without padding the maskless text encoder', async () => {
  const encode = await encoder()
  expect(await encode('  front door  ', new AbortController().signal)).toHaveLength(512)
  const feeds = state.run.mock.calls[0][0]
  expect(Object.keys(feeds)).toEqual(['input_ids'])
  expect(feeds.input_ids.dims).toEqual([1, 10])
  expect(Array.from(feeds.input_ids.data)).toEqual([0n, 6n, 7n, 8n, 9n, 10n, 4n, 5n, 11n, 2n])
})

it('keeps each query at its own length while retaining the loaded text session', async () => {
  const encode = await encoder(), signal = new AbortController().signal
  await encode('front', signal)
  await encode('front door front door', signal)
  await encode('front '.repeat(80).trim(), signal)
  expect(state.create).toHaveBeenCalledOnce()
  expect(state.run.mock.calls.map(([feeds]) => feeds.input_ids.dims)).toEqual([[1, 9], [1, 12], [1, 88]])
  for (const [feeds] of state.run.mock.calls) expect(Array.from(feeds.input_ids.data)).not.toContain(1n)
})
