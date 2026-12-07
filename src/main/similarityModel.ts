import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rename, unlink, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openWebAudio } from './webDownload'

export const SIMILARITY_ASSETS = [
  { name: 'preprocessor_config.json', bytes: 541, sha256: '9739f58296aa6f9ac18008fd0150fb2649bc554985fbde86d0a4041c882ac753' },
  { name: 'onnx/audio_model_quantized.onnx', bytes: 34301667, sha256: '3fcff2c8824e7bcb83a983f2a49edab3b60cbcf4872ac70efee517355173bd1f' }
] as const
export const SIMILARITY_TEXT_ASSETS = [
  { name: 'tokenizer_config.json', bytes: 1392, sha256: '2c964a338683aec3695ea37687271e75b40905233f5d2a5bbb9be8cb40c4d0a0' },
  { name: 'tokenizer.json', bytes: 2108774, sha256: 'dc239041d98de27ffc3975473a1a23e3db4c937b23c138c38bbc66588bd247e5' },
  { name: 'onnx/text_model_quantized.onnx', bytes: 126603263, sha256: '1a3df8b197e249816e08415fd040434c44762b2eea7eb7bf8a48a0f0bf3c14e5' }
] as const
type ModelKind = 'audio' | 'text'
const assets = (kind: ModelKind): readonly { name: string; bytes: number; sha256: string }[] =>
  kind === 'text' ? SIMILARITY_TEXT_ASSETS : SIMILARITY_ASSETS
export const similarityModelBytes = (kind: ModelKind): number => assets(kind).reduce((sum, asset) => sum + asset.bytes, 0)
const origin = 'https://huggingface.co/Xenova/clap-htsat-unfused/resolve/c28f2883575e590e04d3146ff0713c2448d691ba/'

export async function similarityModelReady(root: string, kind: ModelKind = 'audio'): Promise<boolean> {
  return (await Promise.all(assets(kind).map(async asset => {
    const info = await stat(join(root, asset.name)).catch(() => undefined)
    return info?.isFile() && info.size === asset.bytes
  }))).every(Boolean)
}

async function verified(path: string, asset: { bytes: number; sha256: string }, signal: AbortSignal): Promise<boolean> {
  try {
    if ((await stat(path)).size !== asset.bytes) return false
    const hash = createHash('sha256')
    for await (const data of createReadStream(path, { signal })) hash.update(data)
    return hash.digest('hex') === asset.sha256
  } catch { signal.throwIfAborted(); return false }
}

export async function prepareSimilarityModel(root: string, signal: AbortSignal, progress: (done: number, total: number) => void, kind: ModelKind = 'audio'): Promise<void> {
  const total = similarityModelBytes(kind)
  let done = 0
  for (const asset of assets(kind)) {
    signal.throwIfAborted()
    const path = join(root, asset.name)
    if (await verified(path, asset, signal)) { done += asset.bytes; progress(done, total); continue }
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${randomUUID()}.partial`
    let response: Awaited<ReturnType<typeof openWebAudio>>['response'] | undefined
    try {
      response = (await openWebAudio(origin + asset.name, signal)).response
      if (response.statusCode !== 200) throw new Error('The similarity model download was incomplete.')
      const output = await open(temporary, 'wx', 0o600)
      const hash = createHash('sha256'); let bytes = 0
      const abort = (): void => { response?.destroy(signal.reason) }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      try {
        for await (const part of response) {
          signal.throwIfAborted()
          const data = Buffer.from(part); bytes += data.length
          if (bytes > asset.bytes) throw new Error('The similarity model download exceeds its expected size.')
          hash.update(data)
          let offset = 0
          while (offset < data.length) offset += (await output.write(data, offset, data.length - offset)).bytesWritten
          progress(done + bytes, total)
        }
        if (bytes !== asset.bytes || hash.digest('hex') !== asset.sha256)
          throw new Error('Similarity model verification failed. Retry the download.')
        await output.sync()
      } finally { signal.removeEventListener('abort', abort); await output.close() }
      signal.throwIfAborted()
      await rename(temporary, path)
      done += asset.bytes; progress(done, total)
    } finally { response?.destroy(); await unlink(temporary).catch(() => {}) }
  }
}
