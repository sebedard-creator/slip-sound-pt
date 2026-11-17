import { readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { ProToolsPlacement, ProToolsTarget } from '../shared/proTools'

const helper = readFileSync(resolve('ptsl-local/spot.cjs'), 'utf8')
const source = '/Sessions/Film/Audio Files/écho & "test".wav'

type Result = ProToolsPlacement & {
  version?: string | null
  directSpot?: boolean
  sessionPath?: string
  target?: ProToolsTarget
}
interface Scenario {
  nativeInstalled?: boolean
  targetChanged?: 'cursor' | 'session' | 'track'
  linked?: boolean
  playing?: boolean
  selectedCount?: number
  implicitTrack?: boolean
  channelMismatch?: boolean
  denied?: boolean
  nativeTimeout?: boolean
  symlinkEscape?: boolean
}
interface Request {
  command: number
  version: number
  body: Record<string, unknown>
}

function fields(bytes: Buffer): Map<number, number | Buffer> {
  let offset = 0
  const read = (): number => {
    let value = 0
    let shift = 0
    for (;;) {
      const byte = bytes[offset++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
      shift += 7
    }
  }
  const result = new Map<number, number | Buffer>()
  while (offset < bytes.length) {
    const tag = read()
    if ((tag & 7) === 0) result.set(tag >> 3, read())
    else {
      const length = read()
      result.set(tag >> 3, bytes.subarray(offset, offset + length))
      offset += length
    }
  }
  return result
}

function response(body: object): Buffer {
  const json = Buffer.from(JSON.stringify(body))
  let size = json.length
  const length: number[] = []
  while (size >= 128) {
    length.push((size % 128) + 128)
    size = Math.floor(size / 128)
  }
  length.push(size)
  // Completed PTSL response, followed by its JSON response body.
  const payload = Buffer.concat([Buffer.from([10, 2, 24, 3, 18, ...length]), json])
  const frame = Buffer.alloc(5)
  frame.writeUInt32BE(payload.length, 1)
  return Buffer.concat([frame, payload])
}

async function runHelper(version: string | null, args: string[], options: Scenario = {}): Promise<{
  result: Result
  requests: Request[]
  nativeCalls: string[][]
  connected: boolean
}> {
  const output: string[] = []
  const requests: Request[] = []
  const nativeCalls: string[][] = []
  const exited = new Error('helper exited')
  const legacy = /^(?:20)?24\.3/.test(version ?? '')
  let connected = false
  let authorized = false
  const reply = (command: number): object => {
    switch (command) {
      case 13: return {}
      case 70: return { session_id: 'test-session' }
      case 43: return { session_path: { path: authorized && options.targetChanged === 'session'
        ? '/Sessions/Another/Another.ptx' : '/Sessions/Film/Film.ptx' } }
      case 35: return { sample_rate: legacy ? 'SR_48000' : 'SRate_48000' }
      case 36: return { current_setting: legacy ? 'Bit24' : 'BDepth_24' }
      case 82:
      case 131: return {
        in_time: authorized && options.targetChanged === 'cursor' ? '901' : '900',
        out_time: authorized && options.targetChanged === 'cursor' ? '901' : '900'
      }
      case 79: return { edit_mode_options: {
        link_track_and_edit_selection: options.linked !== false,
        link_timeline_and_edit_selection: options.linked !== false
      } }
      case 59: return { current_setting: options.playing ? 'TS_TransportPlaying' : 'TS_TransportStopped' }
      case 3: {
        if (legacy && !requests.at(-1)?.body.pagination_request) throw new Error('pagination_request')
        return { track_list: Array.from({ length: options.selectedCount ?? (options.implicitTrack ? 2 : 1) }, (_, index) => ({
        id: authorized && options.targetChanged === 'track' ? 'other-track' : 'track-' + index, name: 'FX ' + (index + 1),
        type: legacy ? 'TT_Audio' : 'TType_Audio',
        format: legacy ? (options.channelMismatch ? 'TF_Mono' : 'TF_Stereo') : 'TFormat_Stereo',
        track_attributes: { is_selected: legacy ? (options.implicitTrack && index === 1 ? 'SetImplicitly' : 'SetExplicitly') : 'TAState_SetExplicitly' }
      })) }
      }
      case 123: return { file_list: [{ destination_file_list: [{
        file_path: '/Sessions/Film/Audio Files/copied.wav', clip_id_list: ['left', 'right']
      }] }] }
      case 124: return {}
      default: throw new Error('Unexpected Pro Tools command ' + command)
    }
  }
  const context = {
    Buffer,
    __dirname: '/helpers',
    process: { argv: ['node', 'spot.cjs', ...args], env: {}, exit: () => { throw exited } },
    console: { log: (line: string) => output.push(line) },
    require: (name: string): unknown => {
      if (name === 'node:path') return posix
      if (name === 'node:fs') return {
        existsSync: () => options.nativeInstalled !== false,
        realpathSync: (path: string) => options.symlinkEscape && path === source ? '/tmp/escaped.wav' : posix.resolve(path)
      }
      if (name === 'node:child_process') return {
        execFileSync: (file: string, argv: string[]) => {
          if (file === '/usr/libexec/PlistBuddy') {
            if (!version) throw new Error('Pro Tools is not installed')
            return version
          }
          expect(file).toBe('/helpers/pro-tools-spot-legacy')
          nativeCalls.push(argv)
          if (argv[0] === '--authorize') {
            authorized = true
            return JSON.stringify(options.denied
              ? { error: 'Automation permission denied', retryable: true }
              : { authorized: true, pid: 321 })
          }
          if (options.nativeTimeout) throw new Error('Native Spot timed out')
          return JSON.stringify({ message: 'Placed at edit insertion.', retryable: false })
        }
      }
      if (name === 'node:http2') return { connect: () => {
        connected = true
        return {
          on: () => undefined,
          destroy: () => undefined,
          request: () => {
            let command = 0
            return {
              setTimeout: () => undefined,
              on: (event: string, listener: (headers: object) => void) => {
                if (event === 'response') listener({ 'grpc-status': '0' })
              },
              end: (request: Buffer) => {
                const envelope = fields(request.subarray(5))
                const header = fields(envelope.get(1) as Buffer)
                command = header.get(2) as number
                requests.push({ command, version: header.get(3) as number,
                  body: envelope.has(2) ? JSON.parse((envelope.get(2) as Buffer).toString()) : {} })
              },
              async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> { yield response(reply(command)) }
            }
          }
        }
      } }
      throw new Error(`Unexpected helper dependency: ${name}`)
    }
  }
  try {
    await runInNewContext(helper, context)
  } catch (error) {
    if (error !== exited) throw error
  }
  return { result: JSON.parse(output[0]), requests, nativeCalls, connected }
}

async function place(options: Scenario = {}, path = source, frames = '48000'): Promise<Awaited<ReturnType<typeof runHelper>>> {
  const target = (await runHelper('2024.3.1', ['--session'])).result.target!
  return runHelper('2024.3.1', [path, '48000', '24', '2', '3', target.token, frames], options)
}

describe('Pro Tools 2024.3 direct Spot', () => {
  it.each(['2024.3.1', '24.3.1', '2024.3'])('offers legacy Spot for %s when the native helper is installed', async version => {
    const { result, connected } = await runHelper(version, ['--capabilities'])
    expect(result).toEqual({ version, directSpot: true })
    expect(connected).toBe(false)
  })

  it('does not offer legacy Spot without its native helper', async () => {
    expect((await runHelper('2024.3.1', ['--capabilities'], { nativeInstalled: false })).result.directSpot).toBe(false)
  })

  it('does not offer placement when the installed version cannot be read', async () => {
    expect((await runHelper(null, ['--capabilities'])).result.directSpot).toBe(false)
  })

  it('reads the session path using version 3 without requiring a native helper', async () => {
    const { result, requests } = await runHelper('2024.3.1', ['--session-path'], { nativeInstalled: false })
    expect(result.sessionPath).toBe('/Sessions/Film/Film.ptx')
    // HostReadyCheck (13), RegisterConnection (70), GetSessionPath (43).
    expect(requests.map(request => request.command)).toEqual([13, 70, 43])
    expect(requests.every(request => request.version === 3)).toBe(true)
  })

  it('reads the legacy cursor and enums, and declares the persistent-file requirement', async () => {
    const { result, requests } = await runHelper('2024.3.1', ['--session'])
    expect(result.target).toMatchObject({ sampleRate: 48000, bitDepth: 24, channels: 2,
      name: 'FX 1', position: '900', requiresPersistentSource: true })
    expect(requests.find(request => request.command === 82)?.body).toEqual({ time_scale: 'Samples' })
    expect(requests.some(request => [123, 124, 131].includes(request.command))).toBe(false)
  })

  it('sends explicit pagination and the selected-track filter required by Pro Tools 2024.3', async () => {
    const { result, requests } = await runHelper('2024.3.1', ['--session'])
    expect(result.error).toBeUndefined()
    expect(requests.find(request => request.command === 3)?.body).toEqual({
      pagination_request: { limit: 1000, offset: 0 },
      track_filter_list: [{ filter: 'Selected', is_inverted: false }],
      is_filter_list_additive: false
    })
  })

  it('authorizes, rechecks the target, then sends the persistent WAV with its exact frame count', async () => {
    const { result, nativeCalls, requests } = await place()
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '48000', '321']])
    expect(requests.filter(request => request.command === 82)).toHaveLength(2)
    expect(requests.some(request => [123, 124, 131].includes(request.command))).toBe(false)
  })

  it.each(['cursor', 'session', 'track'] as const)('rejects a %s change during the macOS consent prompt', async targetChanged => {
    const { result, nativeCalls } = await place({ targetChanged })
    expect(result.error).toContain('target changed')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([['--authorize']])
  })

  it('rejects temporary media outside the session Audio Files folder', async () => {
    const { result, nativeCalls } = await place({}, '/tmp/clip.wav')
    expect(result.error).toContain('Audio Files')
    expect(nativeCalls).toEqual([])
  })

  it('rejects a symlink that escapes the session Audio Files folder', async () => {
    const { result, nativeCalls } = await place({ symlinkEscape: true })
    expect(result.error).toContain('Audio Files')
    expect(nativeCalls).toEqual([])
  })

  it('refuses a clip that exceeds the legacy signed 32-bit frame range', async () => {
    const { result, nativeCalls } = await place({}, source, '2147483648')
    expect(result.error).toContain('too long')
    expect(nativeCalls).toEqual([])
  })

  it('keeps permission denial retryable without sending Spot', async () => {
    const { result, nativeCalls } = await place({ denied: true })
    expect(result).toMatchObject({ error: 'Automation permission denied', retryable: true })
    expect(nativeCalls).toEqual([['--authorize']])
  })

  it('does not allow an automatic retry when the native send times out', async () => {
    const { result } = await place({ nativeTimeout: true })
    expect(result.retryable).toBe(false)
    expect(result.error).toContain('Check the Pro Tools Clip List and timeline')
  })

  it.each([
    [{ linked: false }, 'Link Track'],
    [{ playing: true }, 'Stop Pro Tools'],
    [{ selectedCount: 2 }, 'Select one'],
    [{ implicitTrack: true }, 'Select one'],
    [{ channelMismatch: true }, 'Select one']
  ] as const)('rejects an incompatible editing state before sending audio: %j', async (options, message) => {
    const { result, nativeCalls } = await place(options)
    expect(result.error).toContain(message)
    expect(nativeCalls).toEqual([])
  })

  it('preserves the modern PTSL import and placement path', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests, nativeCalls } = await runHelper('2026.4.0',
      ['/tmp/clip.wav', '48000', '24', '2', '3', target.token, '48000'])
    expect(result.message).toContain('Placed on FX 1')
    expect(requests.some(request => request.command === 123)).toBe(true)
    expect(requests.find(request => request.command === 124)?.body).toMatchObject({ dst_track_id: 'track-0' })
    expect(nativeCalls).toEqual([])
  })
})
