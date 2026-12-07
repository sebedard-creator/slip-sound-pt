import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeSignature } from './similarityCore'
import { clapTextQuery } from '../shared/clapText'

export async function loadClapTextEncoder(root: string): Promise<(query: string, signal: AbortSignal) => Promise<Float32Array>> {
  const [{ RobertaTokenizer }, runtime, tokenizerJSON, tokenizerConfig] = await Promise.all([
    import('@xenova/transformers'), import('onnxruntime-node'),
    readFile(join(root, 'tokenizer.json'), 'utf8'), readFile(join(root, 'tokenizer_config.json'), 'utf8')
  ])
  // Construct the pinned local tokenizer directly; inference never consults a model hub.
  const tokenizer = new RobertaTokenizer(JSON.parse(tokenizerJSON), JSON.parse(tokenizerConfig))
  const ort = runtime.default ?? runtime
  const session = await ort.InferenceSession.create(join(root, 'onnx/text_model_quantized.onnx'),
    { intraOpNumThreads: 2, interOpNumThreads: 1, executionProviders: ['cpu'] })
  return async (query, signal) => {
    signal.throwIfAborted()
    // This export accepts input_ids without an attention_mask. Padding a single
    // query would be treated as text and distort its alignment with audio.
    // Use the reference zero-shot audio caption format, also for short keyword queries.
    const text = `This is a sound of ${clapTextQuery(query)}.`
    const inputs = tokenizer(text, { padding: false, truncation: true, max_length: 512 })
    const feeds = Object.fromEntries(session.inputNames.map(name => {
      const input = inputs[name]
      if (!input) throw new Error(`The CLAP tokenizer did not produce ${name}.`)
      return [name, new ort.Tensor(input.type, input.data, input.dims)]
    }))
    signal.throwIfAborted()
    const result = await session.run(feeds)
    signal.throwIfAborted()
    return normalizeSignature(result.text_embeds.data as Float32Array)
  }
}
