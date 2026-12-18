import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { audioInputs, audioMapping, audioSourceVersion, splitAudioSource } from './audioSource'
import { normalizeSignature, similarityWindows, strongestChannel, type Signature } from './similarityCore'
import { SIMILARITY_SAMPLE_RATE, SIMILARITY_WINDOW_SECONDS, validateSimilarityRegion } from '../shared/similarity'
import type { TransferRegion } from '../shared/proTools'

export async function similarityExcerpt(ffmpeg: string, path: string, channels: number, start: number,
  signal: AbortSignal, seconds?: number): Promise<Float32Array> {
  const length = seconds ?? SIMILARITY_WINDOW_SECONDS
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(length) || length <= 0 ||
      length > SIMILARITY_WINDOW_SECONDS || !Number.isInteger(channels) || channels < 1 || channels > 32)
    throw new Error('Invalid similarity audio bounds or channels.')
  const frames = Math.round(length * SIMILARITY_SAMPLE_RATE)
  if (!frames) throw new Error('Select at least one audio sample.')
  const split = await splitAudioSource(path)
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-filter_threads', '1', '-filter_complex_threads', '1',
      ...audioInputs(path, split, start), ...audioMapping(split, [
        // Restrict selected source audio before resampling, so filter context cannot leak past Out.
        ...(seconds === undefined ? [] : [`atrim=duration=${length.toFixed(9)}`]),
        `aresample=${SIMILARITY_SAMPLE_RATE}`, `atrim=end_sample=${frames}`
      ]), '-threads', '1', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1']
    const child = spawn(ffmpeg, args, { windowsHide: true })
    const parts: Buffer[] = []; let bytes = 0, stderr = '', failure: Error | undefined
    const abort = (): void => { child.kill() }
    const timer = setTimeout(() => { failure = new Error('Similarity audio decoding stalled.'); child.kill() }, 30000)
    signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort()
    child.stdout.on('data', (part: Buffer) => {
      timer.refresh(); bytes += part.length
      if (bytes > (length + 1) * SIMILARITY_SAMPLE_RATE * channels * 4) {
        failure = new Error('Decoded similarity excerpt exceeds its limit.'); child.kill()
      } else parts.push(part)
    })
    child.stderr.on('data', (part: Buffer) => { stderr = (stderr + part.toString()).slice(-2000) })
    child.on('error', error => { failure = error })
    child.on('close', code => {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else if (failure || code !== 0) reject(failure ?? new Error(stderr || 'Similarity audio decoding failed.'))
      else {
        try {
          const samples = strongestChannel(Buffer.concat(parts), channels).subarray(0, frames)
          if (seconds !== undefined && samples.length < frames - 1)
            throw new Error('The selection extends beyond the current audio. Reload the sound and select it again.')
          resolve(samples)
        } catch (error) { reject(error) }
      }
    })
  })
}

// Whole-file scans and temporary selection queries share the same channel handling and CLAP averaging.
// This function never saves a signature; the scan owner alone commits whole-file analyses.
export async function analyzeSimilarityAudio(
  source: { path: string; duration: number; channels: number; stamp: string }, ffmpeg: string,
  encode: (samples: Float32Array) => Promise<Float32Array>, signal: AbortSignal,
  cooperate: () => Promise<void>, region?: TransferRegion
): Promise<Omit<Signature, 'id'>> {
  let bounds = region ? validateSimilarityRegion(region) : { start: 0, end: source.duration }
  if (!Number.isFinite(source.duration) || source.duration <= 0) throw new Error('Audio duration is unavailable.')
  if (bounds.end > source.duration + 1 / SIMILARITY_SAMPLE_RATE || bounds.start >= source.duration)
    throw new Error('The selection extends beyond the source audio.')
  bounds = { start: bounds.start, end: Math.min(bounds.end, source.duration) }
  const vectors: Float32Array[] = [], hash = createHash('sha256')
    .update(region ? JSON.stringify(['region-v1', source.duration, bounds.start, bounds.end]) : String(source.duration))
  for (const offset of similarityWindows(bounds.end - bounds.start)) {
    await cooperate(); signal.throwIfAborted()
    const start = bounds.start + offset
    const seconds = region ? Math.min(SIMILARITY_WINDOW_SECONDS, bounds.end - start) : undefined
    const samples = await similarityExcerpt(ffmpeg, source.path, source.channels, start, signal, seconds)
    if (!samples.some(value => value !== 0)) continue
    hash.update(String(start)); hash.update(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))
    const vector = await encode(samples)
    signal.throwIfAborted(); vectors.push(vector)
  }
  if (!vectors.length) throw new Error('No audible samples were found in the analyzed excerpts.')
  const average = new Float32Array(vectors[0].length)
  for (const vector of vectors) for (let i = 0; i < average.length; i++) average[i] += vector[i] / vectors.length
  if (await audioSourceVersion(source.path) !== source.stamp) throw new Error('Audio changed during similarity analysis. Retry this sound.')
  signal.throwIfAborted()
  return { path: source.path, stamp: source.stamp, fingerprint: hash.digest('hex'), vector: normalizeSignature(average) }
}
