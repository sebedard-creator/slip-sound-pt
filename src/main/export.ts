import { audioInputs, audioMapping, splitAudioSource, type SplitAudioSource } from './audioSource'
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'
import { existsSync } from 'fs'
import { join } from 'path'
import { copyFile, link, mkdtemp, open, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mediaFilename, type MediaNameFields } from '../shared/mediaNaming'
import { readMediaNameFields } from './mediaNaming'
import ffmpegPath from 'ffmpeg-static'
import { parseAudioHeader, readAudioMeta } from './audioMeta'
import { monoFilters, validateSumToMono } from '../shared/mono'
import { validatePreservePitch, validateVarispeed, varispeedFilters, varispeedSuffix } from '../shared/varispeed'
import { renderTimeStretch } from './timeStretchRender'

export type ExportFormat = 'wav' | 'ogg'
export type BitDepth = 16 | 24 | 32

// User-visible exports share one naming and publication policy; cache/internal paths still use exportRegion directly.
export async function exportNamedAudio(
  params: Omit<ExportParams, 'destPath'>,
  destination: string,
  inherited?: MediaNameFields
): Promise<string> {
  const fields = await readMediaNameFields(params.sourcePath, inherited)
  const effects =
    varispeedSuffix(validateVarispeed(params.varispeed), validatePreservePitch(params.preservePitch)) +
    (validateSumToMono(params.sumToMono) ? '__mono' : '')
  const stage = await mkdtemp(join(destination, '.slip-export-'))
  const output = join(stage, `audio.${params.format}`)
  try {
    await exportRegion({ ...params, destPath: output })
    const file = await open(output, 'r+')
    try {
      await file.sync()
    } finally {
      await file.close()
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      const name = mediaFilename(
        fields,
        randomUUID().replaceAll('-', '').slice(0, 12),
        params.format,
        effects
      )
      const path = join(destination, name)
      try {
        await link(output, path)
        return path
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'EEXIST') continue
        if (!['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EINVAL'].includes(code ?? '')) throw error
        try {
          await copyFile(output, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
          return path
        } catch (copyError) {
          if ((copyError as NodeJS.ErrnoException).code === 'EEXIST') continue
          throw copyError
        }
      }
    }
    throw new Error('Could not reserve a unique export filename')
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export interface ExportParams {
  sourcePath: string
  destPath: string
  format: ExportFormat
  sampleRate: number
  bitDepth?: BitDepth
  oggQuality?: number // 0-10 (libvorbis VBR scale), default 5
  start?: number
  end?: number
  varispeed?: number
  preservePitch?: boolean
  sumToMono?: boolean
}

const WAV_CODECS: Record<BitDepth, string> = {
  16: 'pcm_s16le',
  24: 'pcm_s24le',
  32: 'pcm_f32le'
}

function trimArgs(start?: number, end?: number): string[] {
  const args: string[] = []
  if (start !== undefined) args.push('-ss', start.toFixed(3))
  if (end !== undefined) args.push('-to', end.toFixed(3))
  return args
}

// With a filter chain the trim has to happen inside it: -ss/-to after -i are
// output timestamps, which speed changes would otherwise shift.
function trimFilter(start?: number, end?: number): string[] {
  if (start === undefined && end === undefined) return []
  const bounds = [
    start !== undefined ? `start=${start.toFixed(6)}` : '',
    end !== undefined ? `end=${end.toFixed(6)}` : ''
  ]
  return [`atrim=${bounds.filter(Boolean).join(':')}`, 'asetpts=PTS-STARTPTS']
}

function buildArgs(params: ExportParams, filters: string[], source?: SplitAudioSource, input?: string[]): string[] {
  const {
    sourcePath,
    destPath,
    format,
    sampleRate,
    bitDepth = 16,
    oggQuality = 5,
    start,
    end
  } = params
  const args = ['-y', '-nostdin', ...(input ?? audioInputs(sourcePath, source)), '-vn']

  if (filters.length > 0 || source)
    args.push(...audioMapping(source, [...trimFilter(start, end), ...filters]))
  else args.push(...audioMapping(), ...trimArgs(start, end))

  args.push('-ar', String(sampleRate))

  if (format === 'wav') {
    args.push('-c:a', WAV_CODECS[bitDepth] ?? WAV_CODECS[16])
  } else {
    args.push('-c:a', 'libvorbis', '-q:a', String(Math.min(10, Math.max(0, oggQuality))))
  }

  args.push(destPath)
  return args
}

export function getFfmpegPath(): string | null {
  if (process.resourcesPath) {
    const bundled = join(process.resourcesPath, 'ffmpeg')
    if (existsSync(bundled)) return bundled
  }
  if (!ffmpegPath) return null
  return ffmpegPath.replace('app.asar', 'app.asar.unpacked')
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = getFfmpegPath()
    if (!bin) {
      reject(new Error('ffmpeg binary not found'))
      return
    }
    const proc = spawn(bin, args)
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) resolve(stdout + stderr)
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`))
    })
  })
}

export async function exportRegion(params: ExportParams): Promise<void> {
  const rate = validateVarispeed(params.varispeed)
  const preservePitch = validatePreservePitch(params.preservePitch)
  const mono = validateSumToMono(params.sumToMono)
  const filters: string[] = []
  const source = await splitAudioSource(params.sourcePath)
  if (preservePitch && rate !== 1) {
    const info = await sourceAudioMeta(params.sourcePath)
    const bin = getFfmpegPath()
    if (!bin) throw new Error('ffmpeg binary not found')
    const channels = mono ? 1 : info.channels
    const decodeFilters = [...trimFilter(params.start, params.end), ...(mono ? monoFilters(info.channels) : []),
      `aresample=${params.sampleRate}`]
    const encode = buildArgs({ ...params, start: undefined, end: undefined }, [], undefined,
      ['-f', 'f32le', '-ar', String(params.sampleRate), '-ac', String(channels), '-i', 'pipe:0'])
    await renderTimeStretch({ ffmpeg: bin, decodeArgs: ['-hide_banner', '-nostdin', '-v', 'error',
      ...audioInputs(params.sourcePath, source), ...audioMapping(source, decodeFilters),
      '-vn', '-sn', '-dn', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'],
      encodeArgs: encode, sampleRate: params.sampleRate, channels, rate })
    return
  }
  if (mono || rate !== 1) {
    const info = await sourceAudioMeta(params.sourcePath)
    if (mono) filters.push(...monoFilters(info.channels))
    filters.push(...varispeedFilters(rate, info.sampleRate, params.sampleRate))
  }
  await runFfmpeg(buildArgs(params, filters, source))
}

// The fast header reader does not cover every supported container (e.g. AIFF).
// Ask the same decoder used for export when the header cannot supply a rate.
export async function sourceAudioMeta(
  path: string
): Promise<{ sampleRate: number; channels: number }> {
  const split = await splitAudioSource(path)
  if (split) return { sampleRate: split.sampleRate, channels: split.channels }
  const cached = readAudioMeta(path)
  if (cached.sampleRate && cached.channels)
    return { sampleRate: cached.sampleRate, channels: cached.channels }
  const bin = getFfmpegPath()
  if (!bin) throw new Error('ffmpeg binary not found')
  const { stdout } = await promisify(execFile)(
    bin,
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'error',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-t',
      '0',
      '-c:a',
      'pcm_s24le',
      '-f',
      'wav',
      'pipe:1'
    ],
    { encoding: 'buffer', maxBuffer: 256 * 1024 }
  )
  const info = parseAudioHeader('probe.wav', stdout, stdout.length)
  if (!info.sampleRate || !info.channels)
    throw new Error('Unknown source sample rate or channel count')
  return { sampleRate: info.sampleRate, channels: info.channels }
}

export async function sourceSampleRate(path: string): Promise<number> {
  return (await sourceAudioMeta(path)).sampleRate
}
