import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import {
  SESSION_BIT_DEPTHS, SESSION_SAMPLE_RATES,
  type ProToolsTransfer, type ProToolsTransferRequest
} from '../shared/proTools'
import { getFfmpegPath, resolveChain, sanitizeStem } from './export'
import { normalizeSettings, type ProcessingSettings } from '../shared/processing'

const run = promisify(execFile)
const codecs = { 16: 'pcm_s16le', 24: 'pcm_s24le', 32: 'pcm_f32le' } as const
const ffmpegOptions = { encoding: 'buffer', maxBuffer: 256 * 1024 } as const

interface WaveFormat {
  channels: number
  sampleRate: number
  channelMask: number
  blockAlign: number
  bitDepth: number
  format: number
}

function waveHeader(buffer: Buffer): WaveFormat & { dataOffset?: number; dataBytes?: number; timeReference?: bigint } {
  const riff = buffer.toString('ascii', 0, 4)
  if ((riff !== 'RIFF' && riff !== 'RF64') || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('FFmpeg did not produce a WAV header')
  }
  let format: WaveFormat | undefined
  let rf64Data: number | undefined
  let timeReference: bigint | undefined
  for (let pos = 12; pos + 8 <= buffer.length;) {
    const id = buffer.toString('ascii', pos, pos + 4)
    const bytes = buffer.readUInt32LE(pos + 4)
    const body = pos + 8
    if (id === 'data' && format) {
      return { ...format, timeReference, dataOffset: body,
        dataBytes: riff === 'RF64' && bytes === 0xffffffff ? rf64Data : bytes }
    }
    if (body + bytes > buffer.length) break
    if (id === 'ds64' && bytes >= 28) rf64Data = Number(buffer.readBigUInt64LE(body + 8))
    if (id === 'bext' && bytes >= 346) timeReference = buffer.readBigUInt64LE(body + 338)
    if (id === 'fmt ' && bytes >= 16) {
      const tag = buffer.readUInt16LE(body)
      const extensible = tag === 0xfffe && bytes >= 40
      const channels = buffer.readUInt16LE(body + 2)
      format = {
        channels, sampleRate: buffer.readUInt32LE(body + 4), blockAlign: buffer.readUInt16LE(body + 12),
        bitDepth: buffer.readUInt16LE(body + 14), format: extensible ? buffer.readUInt16LE(body + 24) : tag,
        channelMask: extensible ? buffer.readUInt32LE(body + 20) : channels === 1 ? 4 : channels === 2 ? 3 : 0
      }
    }
    pos = body + bytes + bytes % 2
  }
  if (!format) throw new Error('Missing WAV audio format')
  return format
}

async function verifyOutput(
  path: string, profile: ProToolsTransferRequest['profile'], channels: number, timeReference?: number
): Promise<{ frames: number; mask: number; size: number }> {
  const file = await open(path, 'r')
  try {
    const size = (await file.stat()).size
    const bytes = Buffer.alloc(Math.min(16384, size))
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
    const wave = waveHeader(bytes.subarray(0, bytesRead))
    const { dataOffset, dataBytes, blockAlign } = wave
    if (!dataOffset || !dataBytes || !blockAlign || dataOffset + dataBytes > size || dataBytes % blockAlign ||
        wave.sampleRate !== profile.sampleRate || wave.bitDepth !== profile.bitDepth ||
        wave.channels !== channels || blockAlign !== channels * profile.bitDepth / 8 ||
        wave.format !== (profile.bitDepth === 32 ? 3 : 1)) {
      throw new Error('The rendered WAV did not match the session profile or contained no complete audio frames')
    }
    if (timeReference !== undefined && wave.timeReference !== BigInt(timeReference)) {
      throw new Error('The rendered BWF timestamp did not match the requested placement')
    }
    await file.sync()
    return { frames: dataBytes / blockAlign, mask: wave.channelMask, size }
  } finally {
    await file.close()
  }
}

export function validateProToolsTransfer(request: ProToolsTransferRequest): void {
  if (!request || typeof request.sourcePath !== 'string' || !isAbsolute(request.sourcePath)) {
    throw new Error('Choose a catalog audio file')
  }
  const { profile, region, spot } = request
  if (!profile || !SESSION_SAMPLE_RATES.some(rate => rate === profile.sampleRate) ||
      !SESSION_BIT_DEPTHS.includes(profile.bitDepth) ||
      (profile.channels !== 'interleaved' && profile.channels !== 'split-mono')) {
    throw new Error('Choose a supported Pro Tools session audio profile')
  }
  if (region !== null && (!region || !Number.isFinite(region.start) || !Number.isFinite(region.end) ||
      region.start < 0 || region.end <= region.start)) {
    throw new Error('The region needs an end after its nonnegative start')
  }
  if (spot !== undefined && (!spot || !Number.isSafeInteger(spot.timeReference) || spot.timeReference < 0 ||
      spot.timeReference >= 86400 * profile.sampleRate || typeof spot.track !== 'string' ||
      spot.track.length > 120)) {
    throw new Error('Use an integer BWF reference within one day at the selected sample rate')
  }
}

export async function prepareProToolsTransfer(
  request: ProToolsTransferRequest, destination: string, processing?: ProcessingSettings
): Promise<ProToolsTransfer> {
  validateProToolsTransfer(request)
  const bin = getFfmpegPath()
  if (!bin) throw new Error('FFmpeg is unavailable')
  const { sourcePath, profile, region, spot } = request
  const source = await stat(sourcePath, { bigint: true })
  if (!source.isFile()) throw new Error('The source is not an audio file')
  const input = ['-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-guess_layout_max', '0', '-i', sourcePath]
  // A zero-duration WAV lets the same decoder report the rate, channels and
  // layout used by the render without relying on cached catalog metadata.
  const { stdout } = await run(bin, [...input, '-map', '0:a:0', '-t', '0', '-c:a', 'pcm_s24le',
    '-f', 'wav', 'pipe:1'], ffmpegOptions)
  const info = waveHeader(stdout)
  if (!info.sampleRate || !info.channels || info.channels > 32) throw new Error('Unsupported input channel count or rate')
  const startSample = Math.round((region?.start ?? 0) * info.sampleRate)
  const endSample = region ? Math.round(region.end * info.sampleRate) : null
  if (!Number.isSafeInteger(startSample) ||
      (endSample !== null && (!Number.isSafeInteger(endSample) || endSample <= startSample))) {
    throw new Error('The region must contain at least one source sample')
  }

  const filters: string[] = []
  if (endSample !== null) filters.push(`atrim=start_sample=${startSample}:end_sample=${endSample}`)
  filters.push('asetpts=N/SR/TB')
  const settings = processing ? normalizeSettings(processing) : undefined
  const chain = await resolveChain({
    sourcePath,
    start: region ? startSample / info.sampleRate : undefined,
    end: endSample === null ? undefined : endSample / info.sampleRate,
    processing: settings
  })
  filters.push(...chain.filters)
  if (profile.sampleRate !== info.sampleRate) filters.push(`aresample=${profile.sampleRate}`)
  const split = profile.channels === 'split-mono' && info.channels > 1
  const channels = split ? 1 : info.channels
  const id = randomUUID()
  const stem = Array.from(sanitizeStem(basename(sourcePath, extname(sourcePath))) ?? 'audio').slice(0, 48).join('')
  const folder = join(destination, `${stem}-${id}`)
  const stage = await mkdtemp(join(destination, '.slip-transfer-'))
  try {
    const names = Array.from({ length: split ? info.channels : 1 }, (_, index) =>
      `${stem}${chain.filters.length ? "__FX" : ""}${split ? `_CH${String(index + 1).padStart(2, '0')}` : ''}.wav`
    )
    const args = [...input, '-n']
    if (split) {
      const branches = names.map((_, index) => `[s${index}]`)
      const maps = branches.map((branch, index) => `${branch}pan=mono|c0=c${index}[out${index}]`)
      args.push('-filter_complex', `[0:a:0]${filters.join(',')},asplit=${info.channels}${branches.join('')};${maps.join(';')}`)
    }
    for (const [index, name] of names.entries()) {
      args.push('-map', split ? `[out${index}]` : '0:a:0')
      if (!split) args.push('-af', filters.join(','))
      args.push('-map_metadata', '-1', '-map_chapters', '-1', '-c:a', codecs[profile.bitDepth], '-rf64', 'auto')
      if (spot) args.push('-write_bext', '1', '-metadata', `time_reference=${spot.timeReference}`)
      args.push(join(stage, name))
    }
    await run(bin, args, ffmpegOptions)
    const unchanged = await stat(sourcePath, { bigint: true })
    if (source.dev !== unchanged.dev || source.ino !== unchanged.ino || source.size !== unchanged.size ||
        source.mtimeNs !== unchanged.mtimeNs) {
      throw new Error('The source changed or was disconnected during preparation')
    }

    let outputFrames: number | undefined
    const files: ProToolsTransfer['files'] = []
    for (const name of names) {
      const output = await verifyOutput(join(stage, name), profile, channels, spot?.timeReference)
      if (outputFrames !== undefined && outputFrames !== output.frames) throw new Error('Split channels have unequal lengths')
      const outputMask = output.mask || (channels < 3 ? (channels === 1 ? 4 : 3) : 0)
      if (!split && info.channelMask && outputMask !== info.channelMask) {
        throw new Error('The WAV encoder changed the source channel layout. Choose split mono.')
      }
      if (endSample !== null && (!chain.filters.length || (settings?.speed === 1 && settings.pitch === 0))) {
        const expected = (endSample - startSample) * profile.sampleRate / info.sampleRate
        if (Math.abs(output.frames - expected) > (profile.sampleRate === info.sampleRate ? 0 : 1)) {
          throw new Error('The rendered region was shorter or longer than requested. Check the source bounds.')
        }
      }
      outputFrames = output.frames
      files.push({ path: join(folder, name), channels, channelMask: outputMask, bytes: output.size })
    }
    const transfer: ProToolsTransfer = {
      id, folder, files, sourceSampleRate: info.sampleRate, sourceChannels: info.channels,
      sourceChannelMask: info.channelMask, startSample, endSample, outputFrames: outputFrames!, profile, spot
    }
    await writeFile(join(stage, 'transfer.json'), JSON.stringify({
      schema: 1, ...transfer, source: basename(sourcePath), folder: undefined,
      files: files.map(file => ({ ...file, path: basename(file.path) })),
      spot: spot && { mode: 'manual-bwf', unit: 'samples-since-midnight', ...spot }
    }, null, 2) + '\n', { flag: 'wx', flush: true })
    // Publish the entire bundle only after all files and their manifest are verified.
    await rename(stage, folder)
    return transfer
  } catch (error) {
    await rm(stage, { recursive: true, force: true })
    throw error
  }
}
