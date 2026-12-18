import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { readCatalogMedia } from './mediaMetadata'
import {
  assertMediaIdentity,
  readMediaIdentity,
  type MediaIdentity,
  type MediaIdentityOptions
} from '../../ptsl-local/media-identity.cjs'

export interface SplitAudioSource {
  primary: string
  paths: string[]
  filename: string
  filesize: number
  primarySize: number
  channels: number
  sampleRate: number
  frames: number
  version: string
}
const cache = new Map<string, SplitAudioSource>()
const candidate = /^(.*)\.(L|R|C|LFE|Ls|Rs)\.(wav|bwf)$/i

export function audioFileKey(info: BigIntStats): string {
  return `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
}

function audioFileStamp(path: string, device: string | bigint, key: string): string {
  return `${path}:${device}:${key}`
}

export function indexedSourceVersion(parts: { path: string; file_key: string }[], device: string): string {
  const values = parts.map(part => audioFileStamp(part.path, device, part.file_key))
  return createHash('sha256').update(values.join('\n')).digest('hex')
}

export function indexedAudioFileVersion(path: string, device: string, key: string): string {
  return createHash('sha256').update(audioFileStamp(path, device, key)).digest('hex')
}

async function stamps(paths: string[]): Promise<string> {
  const values = await Promise.all(
    paths.map(async (path) => {
      const info = await lstat(path, { bigint: true })
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('Audio source is unavailable')
      return audioFileStamp(path, info.dev, audioFileKey(info))
    })
  )
  return createHash('sha256').update(values.join('\n')).digest('hex')
}

// A complete conventional mono split set is one source. Validate every member before grouping.
export async function splitAudioSource(path: string): Promise<SplitAudioSource | undefined> {
  const name = candidate.exec(basename(path))
  if (!name) return undefined
  const folder = dirname(path)
  const find = async (label: string): Promise<string | undefined> => {
    const variants = [...new Set([label, label.toUpperCase(), label.toLowerCase()])]
    const extensions = [...new Set([name[3], name[3].toLowerCase(), name[3].toUpperCase()])]
    for (const suffix of variants)
      for (const extension of extensions) {
        const member = join(folder, `${name[1]}.${suffix}.${extension}`)
        const info = await lstat(member).catch((error) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
          throw error
        })
        if (info?.isFile() && !info.isSymbolicLink())
          return join(folder, basename(await realpath(member)))
      }
    return undefined
  }
  const known = [...cache.values()].find((group) => group.paths.includes(path))
  if (known?.channels === 6) {
    try {
      if (known.version === (await stamps(known.paths))) return known
      cache.delete(known.primary)
    } catch {
      cache.delete(known.primary)
    }
  }
  const extras = await Promise.all(['C', 'LFE', 'Ls', 'Rs'].map(find))
  const surround = extras.some(Boolean)
  const pair = await Promise.all(['L', 'R'].map(find))
  const found = surround ? [...pair, ...extras] : pair
  if (found.some((member) => !member)) return undefined
  const paths = found as string[]
  const version = await stamps(paths)
  const cached = cache.get(paths[0])
  if (cached?.version === version) return cached
  const sizes = await Promise.all(paths.map(async (member) => Number((await lstat(member)).size)))
  const records = await Promise.all(
    paths.map((member, index) => readCatalogMedia(member, sizes[index]))
  )
  const first = records[0]
  if (
    !first.pcm ||
    ![1, 3].includes(first.pcm.format) ||
    ![8, 16, 24, 32, 64].includes(first.pcm.bitDepth) ||
    !first.audio.sampleRate ||
    first.pcm.frames <= 0
  )
    return undefined
  if (
    records.some(
      (record) =>
        record.audio.channels !== 1 ||
        record.audio.sampleRate !== first.audio.sampleRate ||
        (record.metadata.splitChannels && record.metadata.splitChannels !== paths.length) ||
        record.pcm?.frames !== first.pcm!.frames ||
        record.pcm?.bitDepth !== first.pcm!.bitDepth ||
        record.pcm?.format !== first.pcm!.format ||
        (record.metadata.bwf?.timeReference &&
          first.metadata.bwf?.timeReference &&
          record.metadata.bwf.timeReference !== first.metadata.bwf.timeReference) ||
        (record.metadata.bwf?.originatorReference &&
          first.metadata.bwf?.originatorReference &&
          record.metadata.bwf.originatorReference !== first.metadata.bwf.originatorReference) ||
        (record.metadata.source &&
          first.metadata.source &&
          record.metadata.source !== first.metadata.source)
    )
  )
    return undefined
  if (version !== (await stamps(paths)))
    throw new Error('Split audio changed while checking its channels')
  const source: SplitAudioSource = {
    primary: paths[0],
    paths,
    filename: `${name[1]}.${name[3]}`,
    filesize: sizes.reduce((sum, size) => sum + size, 0),
    primarySize: sizes[0],
    channels: paths.length,
    sampleRate: first.audio.sampleRate,
    frames: first.pcm.frames,
    version
  }
  cache.set(source.primary, source)
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
  return source
}

export async function audioSourceVersion(path: string): Promise<string> {
  const split = await splitAudioSource(path)
  return split ? split.version : stamps([path])
}

export function audioInputs(path: string, split?: SplitAudioSource, start?: number): string[] {
  return (split?.paths ?? [path]).flatMap((member) => [
    ...(start === undefined ? [] : ['-ss', start.toFixed(9)]),
    '-guess_layout_max',
    split ? '1' : '0',
    '-i',
    member
  ])
}

export function audioGraph(split?: SplitAudioSource): { prefix: string; input: string } {
  if (!split) return { prefix: '', input: '0:a:0' }
  const layout = split.channels === 6 ? '5.1' : 'stereo'
  const labels = split.channels === 6 ? ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'] : ['FL', 'FR']
  return {
    prefix:
      split.paths.map((_, index) => `[${index}:a:0]`).join('') +
      `join=inputs=${split.channels}:channel_layout=${layout}:map=${labels.map((label, index) => `${index}.0-${label}`).join('|')}[joined];`,
    input: '[joined]'
  }
}

export function audioMapping(split?: SplitAudioSource, filters: string[] = []): string[] {
  const graph = audioGraph(split)
  if (split)
    return filters.length
      ? [
          '-filter_complex',
          graph.prefix + `${graph.input}${filters.join(',')}[audio]`,
          '-map',
          '[audio]'
        ]
      : ['-filter_complex', graph.prefix.slice(0, -1), '-map', graph.input]
  return ['-map', graph.input, ...(filters.length ? ['-af', filters.join(',')] : [])]
}

export async function readSourceIdentity(
  path: string,
  options: MediaIdentityOptions = {}
): Promise<MediaIdentity> {
  const split = await splitAudioSource(path)
  if (!split) return readMediaIdentity(path, options)
  const total = split.filesize
  let completed = 0
  const hash = createHash('sha256').update(`split-v1:${split.channels}\n`)
  for (const member of split.paths) {
    const identity = await readMediaIdentity(member, {
      signal: options.signal,
      onProgress: (done) => options.onProgress?.(completed + done, total)
    })
    hash.update(`${identity.bytes}:${identity.sha256}\n`)
    completed += identity.bytes
  }
  if (split.version !== (await stamps(split.paths)))
    throw new Error('Split audio changed during identity verification')
  return { bytes: completed, sha256: hash.digest('hex') }
}

export async function assertSourceIdentity(
  path: string,
  expected: MediaIdentity,
  options?: MediaIdentityOptions
): Promise<MediaIdentity> {
  const split = await splitAudioSource(path)
  if (!split) return assertMediaIdentity(path, expected, options)
  const actual = await readSourceIdentity(path, options)
  if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256)
    throw Object.assign(new Error('Split media identity could not be verified'), {
      code: 'MEDIA_IDENTITY_UNVERIFIED'
    })
  return actual
}
