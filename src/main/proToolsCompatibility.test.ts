import { readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { ProToolsPlacement, ProToolsTarget, ProToolsProgressUpdate } from '../shared/proTools'

const helper = readFileSync(resolve('ptsl-local/spot.cjs'), 'utf8')
const source = '/Sessions/Film/Audio Files/écho & "test".wav'

type Result = ProToolsPlacement & {
  version?: string | null
  directSpot?: boolean
  sessionPath?: string
  target?: ProToolsTarget
}
interface Scenario {
  timeline?: { start: string; end: string }[]
  serve?: string[][]
  delayedReads?: boolean
  failFirstRead?: boolean
  wrongIdentity?: 'first' | 'always'
  wrongDestination?: boolean
  monoTarget?: boolean
  sourceRegion?: { start: number; end: number }
  selectionAfterChannel?: 'range' | 'end'
  changedAfterChannel?: 'cursor' | 'track' | 'session' | 'selection'
  failChannel?: number
  rejectChannel?: number
  escapedChannel?: number
  nativeInstalled?: boolean
  selectionEnd?: string
  targetChanged?: 'cursor' | 'session' | 'track' | 'selection'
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
  copies: string[]
  progress: ProToolsProgressUpdate[]
  connections: number
  concurrentReads: number
  replies: { id: number; result: Result }[]
}> {
  const output: string[] = []
  const requests: Request[] = []
  const nativeCalls: string[][] = []
  const copies: string[] = []
  const progress: ProToolsProgressUpdate[] = []
  const wrongPaths = new Set<string>()
  const exited = new Error('helper exited')
  const legacy = /^(?:20)?24\.3/.test(version ?? '')
  let connected = false
  let connections = 0
  let pendingReads = 0
  let concurrentReads = 0
  let failedRead = false
  let authorized = false
  let sent = 0
  const frameIndex = args[0] === '--stack' ? 7 : 6
  const fullFrames = Number(args[frameIndex]) || 48000
  const regionStart = Number(args[frameIndex + 1] ?? 0)
  const regionEnd = Number(args[frameIndex + 2] ?? fullFrames)
  const fillLength = Number(options.selectionEnd ?? 900) - 900
  const end = String(900 + Math.min(regionEnd - regionStart, fillLength > 0 ? fillLength : Infinity))
  const reply = (command: number, request: Request): object => {
    switch (command) {
      case 13: return {}
      case 70: return { session_id: 'test-session' }
      case 43: return { session_path: { path: (authorized && options.targetChanged === 'session') || (sent > 0 && options.changedAfterChannel === 'session')
        ? '/Sessions/Another/Another.ptx' : '/Sessions/Film/Film.ptx' } }
      case 35: return { sample_rate: legacy ? 'SR_48000' : 'SRate_48000' }
      case 36: return { current_setting: legacy ? 'Bit24' : 'BDepth_24' }
      case 82:
      case 131: {
        if ((authorized && options.targetChanged === 'cursor') || (sent > 0 && options.changedAfterChannel === 'cursor')) {
          return { in_time: '901', out_time: '901' }
        }
        if ((authorized && options.targetChanged === 'selection') || (sent > 0 && options.changedAfterChannel === 'selection')) {
          return { in_time: '900', out_time: String(BigInt(options.selectionEnd ?? '900') + 1n) }
        }
        if (sent > 0 && options.timeline?.[sent - 1]) return {
          in_time: options.timeline[sent - 1].start, out_time: options.timeline[sent - 1].end
        }
        return { in_time: sent > 0 && options.selectionAfterChannel === 'end' ? end : '900',
          out_time: sent > 0 && options.selectionAfterChannel ? end : options.selectionEnd ?? '900' }
      }
      case 79: return { edit_mode_options: {
        link_track_and_edit_selection: options.linked !== false,
        link_timeline_and_edit_selection: options.linked !== false
      } }
      case 59: return { current_setting: options.playing ? 'TS_TransportPlaying' : 'TS_TransportStopped' }
      case 3: {
        if (legacy && !request.body.pagination_request) throw new Error('pagination_request')
        return { track_list: Array.from({ length: options.selectedCount ?? (options.implicitTrack ? 2 : 1) }, (_, index) => ({
        id: (authorized && options.targetChanged === 'track') || (sent > 0 && options.changedAfterChannel === 'track') ? 'other-track' : 'track-' + index, name: 'FX ' + (index + 1),
        type: legacy ? 'TT_Audio' : 'TType_Audio',
        format: legacy ? (options.channelMismatch || options.monoTarget ? 'TF_Mono' : 'TF_Stereo') : (options.monoTarget ? 'TFormat_Mono' : 'TFormat_Stereo'),
        track_attributes: { is_selected: legacy ? (options.implicitTrack && index === 1 ? 'SetImplicitly' : 'SetExplicitly') : 'TAState_SetExplicitly' }
      })) }
      }
      case 123: {
        const input = (request.body.file_list as string[])[0]
        const imports = requests.filter(request => request.command === 123).length
        const wrong = options.wrongIdentity === 'always' || (options.wrongIdentity === 'first' && imports === 1)
        const path = options.wrongDestination ? '/Other Session/Audio Files/wrong.wav' : wrong
          ? '/Sessions/Film/Audio Files/' + (input.startsWith('/tmp/') ? posix.basename(input) : 'old-media.wav')
          : request.body.audio_operations === 'AOperations_AddAudio' ? input : '/Sessions/Film/Audio Files/copied.wav'
        if (wrong) wrongPaths.add(path)
        return { file_list: [{ destination_file_list: [{file_id: 'media-' + sent,
          file_path: path, clip_id_list: options.monoTarget ? ['channel-' + sent] : ['left', 'right']}]}] }
      }
      case 127: return { clip_list: [{ clip_ids: ['region-' + sent] }] }
      case 124: sent++; return {}
      default: throw new Error('Unexpected Pro Tools command ' + command)
    }
  }
  const context = {
    Buffer,
    __dirname: '/helpers',
    process: { argv: ['node', 'spot.cjs', ...(options.serve ? ['--serve'] : args)], env: {}, exit: () => { throw exited },
      stdout: { write: (line: string) => output.push(line) },
      stderr: { write: (line: string) => {
        expect(line.startsWith('SLIP_SOUND_PROGRESS ')).toBe(true)
        progress.push(JSON.parse(line.slice(20)))
      } } },
    console: { log: (line: string) => output.push(line) },
    require: (name: string): unknown => {
      if (name === 'node:readline') return { createInterface: () => ({
        async *[Symbol.asyncIterator]() {
          for (const [index, requestArgs] of options.serve!.entries())
            yield JSON.stringify({ id: index + 1, args: requestArgs })
        }
      }) }
      if (name === './media-identity.cjs') {
        const readIdentity = async (path: string): Promise<{ bytes: number; sha256: string }> => ({ bytes: 100, sha256: (wrongPaths.has(path) ? 'b' : 'a').repeat(64) })
        const assertIdentity = async (path: string, expected: { bytes: number; sha256: string }, options?: { onProgress?: (completed: number, total: number) => void }): Promise<{ bytes: number; sha256: string }> => {
          options?.onProgress?.(0, 100)
          const actual = await readIdentity(path)
          if (!expected || actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
            throw Object.assign(new Error('Unverified media identity'), { code: 'MEDIA_IDENTITY_UNVERIFIED' })
          }
          options?.onProgress?.(100, 100)
          return actual
        }
        return { readMediaIdentity: readIdentity, assertMediaIdentity: assertIdentity,
          copyUniqueMedia: async (path: string, _folder: string, expected: { bytes: number; sha256: string }) => {
            await assertIdentity(path, expected)
            const fresh = `/Sessions/Film/Audio Files/fresh-${copies.length}.wav`
            copies.push(fresh)
            return { path: fresh, ...expected }
          }
        }
      }
      if (name === 'node:path') return posix
      if (name === 'node:fs') return {
        existsSync: () => options.nativeInstalled !== false,
        realpathSync: (path: string) => (options.symlinkEscape && path === source) ||
          (options.escapedChannel && path.endsWith(`channel-${options.escapedChannel}.wav`))
          ? '/tmp/escaped.wav' : posix.resolve(path)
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
          if (options.nativeTimeout || options.failChannel === sent + 1) throw new Error('Native Spot timed out')
          if (options.rejectChannel === sent + 1) return JSON.stringify({ error: 'Rejected channel', retryable: true })
          sent++
          return JSON.stringify({ message: 'Placed at edit insertion.', retryable: false })
        }
      }
      if (name === 'node:http2') return { connect: () => {
        connected = true
        connections++
        return {
          on: () => undefined,
          destroy: () => undefined,
          request: () => {
            let command = 0
            let entry: Request
            return {
              setTimeout: () => undefined,
              on: (event: string, listener: (headers: object) => void) => {
                if (event === 'response') listener({ 'grpc-status': '0' })
              },
              end: (request: Buffer) => {
                const envelope = fields(request.subarray(5))
                const header = fields(envelope.get(1) as Buffer)
                command = header.get(2) as number
                entry = { command, version: header.get(3) as number,
                  body: envelope.has(2) ? JSON.parse((envelope.get(2) as Buffer).toString()) : {} }
                requests.push(entry)
              },
              async *[Symbol.asyncIterator](): AsyncGenerator<Buffer> {
                pendingReads++
                concurrentReads = Math.max(concurrentReads, pendingReads)
                try {
                  if (options.delayedReads) await new Promise(resolve => setTimeout(resolve, 2))
                  if (options.failFirstRead && command === 43 && !failedRead) {
                    failedRead = true
                    throw new Error('Stale Pro Tools connection')
                  }
                  yield response(reply(command, entry))
                } finally { pendingReads-- }
              }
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
  const replies = options.serve ? output.map(line => JSON.parse(line)) : []
  return { result: options.serve ? replies[0].result : JSON.parse(output[0]),
    requests, nativeCalls, connected, copies, progress, replies, connections, concurrentReads }
}

async function place(options: Scenario = {}, path = source, frames = '48000'): Promise<Awaited<ReturnType<typeof runHelper>>> {
  const target = (await runHelper('2024.3.1', ['--session'], { selectionEnd: options.selectionEnd })).result.target!
  return runHelper('2024.3.1', [path, '48000', '24', '2', '3', target.token, frames], options)
}

async function stackChannels(count: number, options: Scenario = {}, version = '2024.3.1'): Promise<Awaited<ReturnType<typeof runHelper>> & { paths: string[] }> {
  const mono = { ...options, monoTarget: true }
  const target = (await runHelper(version, ['--session'], { monoTarget: true, selectionEnd: options.selectionEnd })).result.target!
  const paths = Array.from({ length: count }, (_, i) => `/Sessions/Film/Audio Files/channel-${i + 1}.wav`)
  const bounds = options.sourceRegion ? [String(options.sourceRegion.start), String(options.sourceRegion.end)] : []
  return { paths, ...await runHelper(version, ['--stack', JSON.stringify(paths), '48000', '24', '1', '4', target.token, '48000', ...bounds], mono) }
}

describe('Pro Tools 2024.3 direct Spot', () => {
  async function pointSpot(version: string, offset: string, options: Scenario = {}, start = '0', end = '48000') {
    const target = (await runHelper(version, ['--session'], { selectionEnd: options.selectionEnd })).result.target!
    return runHelper(version, [source, '48000', '24', '2', '3', target.token, '48000', start, end,
      JSON.stringify([{ bytes: 100, sha256: 'a'.repeat(64) }]), 'null', offset], options)
  }

  it('aligns a full legacy sound Sync Point to the cursor using a signed native offset', async () => {
    const { result, nativeCalls } = await pointSpot('2024.3.1', '300')
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '48000', '321', '-300']])
  })

  it('retains handles and shifts only timeline placement for a legacy source region', async () => {
    const { result, nativeCalls } = await pointSpot('2024.3.1', '300', {}, '200', '4200')
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '4200', '321', '-300', '200']])
  })

  it('places modern clips earlier so the saved point lands on the captured cursor', async () => {
    const { result, requests } = await pointSpot('2026.4.0', '300')
    expect(result.message).toContain('sample 600')
    expect(requests.find(request => request.command === 124)?.body).toMatchObject({
      dst_location_data: { location: { location: '600' } }
    })
  })

  it.each(['2024.3.1', '2026.4.0'])('gives a PT time selection priority over an out-of-region Sync Point on %s', async version => {
    const { result, requests, nativeCalls } = await pointSpot(version, '50000', { selectionEnd: '1900' }, '200', '4200')
    expect(result.message).toContain('Placed')
    if (version === '2024.3.1') expect(nativeCalls).toEqual([['--authorize'], [source, '1200', '321', '0', '200']])
    else expect(requests.find(request => request.command === 124)?.body).toMatchObject({
      dst_location_data: { location: { location: '900' } }
    })
  })

  it.each(['2024.3.1', '2026.4.0'])('rejects a position before sample zero before authorization or import on %s', async version => {
    const { result, requests, nativeCalls } = await pointSpot(version, '901')
    expect(result.error).toContain('before timeline sample zero')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([])
    expect(requests.some(request => request.command === 123 || request.command === 124)).toBe(false)
  })

  it.each(['-1', '1.5', 'NaN', '9007199254740992', '48001'])('rejects malformed or out-of-range Sync Point offset %s before sending', async offset => {
    const { result, nativeCalls } = await pointSpot('2024.3.1', offset)
    expect(result.error).toMatch(/Sync Point/)
    expect(nativeCalls).toEqual([])
  })

  it.each(['2024.3.1', '2026.4.0'])('keeps every stacked channel at the same shifted insertion on %s', async version => {
    const target = (await runHelper(version, ['--session'], { monoTarget: true })).result.target!
    const paths = [1, 2, 3].map(i => `/Sessions/Film/Audio Files/channel-${i}.wav`)
    const { result, requests, nativeCalls } = await runHelper(version, ['--stack', JSON.stringify(paths),
      '48000', '24', '1', '4', target.token, '48000', '0', '48000',
      JSON.stringify(paths.map(() => ({ bytes: 100, sha256: 'a'.repeat(64) }))), 'null', '300'],
      { monoTarget: true, timeline: paths.map(() => ({ start: '48600', end: '48600' })) })
    expect(result.message).toContain('Placed 3 channels')
    expect(result.message).toContain('at sample 600')
    if (version === '2024.3.1') expect(nativeCalls.slice(1).map(call => call[3])).toEqual(['-300', '-48000', '-48000'])
    else expect(requests.filter(request => request.command === 124).map(request =>
      (request.body.dst_location_data as { location: { location: string } }).location.location)).toEqual(['600', '600', '600'])
  })

  it.each([{}, { position: '899' }, { position: '1000', previous: { start: '900', end: '999' } }])(
    'rejects a malformed or discontinuous sequence context before native placement: %j', async cursor => {
      const target = (await runHelper('2024.3.1', ['--session'])).result.target!
      const { result, nativeCalls } = await runHelper('2024.3.1', [source, '48000', '24', '2', '3', target.token,
        '48000', '0', '48000', JSON.stringify([{ bytes: 100, sha256: 'a'.repeat(64) }]), JSON.stringify(cursor)])
      expect(result.error).toContain('Invalid consecutive Spot position')
      expect(nativeCalls).toEqual([])
    })
  it.each(['unchanged', 'range', 'end'] as const)('chains five legacy clips when Pro Tools leaves its cursor as %s, ignoring fill length', async mode => {
    const target = (await runHelper('2024.3.1', ['--session'], { selectionEnd: '1200' })).result.target!
    const lengths = [48000, 24000, 12000, 1000, 2]
    let position = 900
    let previous: { start: string; end: string } | undefined
    const timeline: { start: string; end: string }[] = []
    const offsets: string[] = []
    const serve = lengths.map((frames, index) => {
      const cursor = { position: String(position), previous }
      const lastRaw = timeline.at(-1)?.start ?? '900'
      offsets.push(String(position - Number(lastRaw)))
      previous = { start: String(position), end: String(position + frames) }
      timeline.push(mode === 'range' ? previous : mode === 'end' ? { start: previous.end, end: previous.end } : { start: '900', end: '1200' })
      position += frames
      return [`/Sessions/Film/Audio Files/clip-${index}.wav`, '48000', '24', '2', '3', target.token,
        String(frames), '0', String(frames), JSON.stringify([{ bytes: 100, sha256: 'a'.repeat(64) }]), JSON.stringify(cursor)]
    })
    const { replies, nativeCalls } = await runHelper('2024.3.1', [], { serve, timeline, selectionEnd: '1200' })
    expect(replies).toHaveLength(5)
    expect(replies.every(reply => reply.result.message && !reply.result.error)).toBe(true)
    const sends = nativeCalls.filter(args => args[0] !== '--authorize')
    expect(sends.map(args => args[1])).toEqual(lengths.map(String))
    expect(sends.map(args => args[3])).toEqual(offsets)
  })

  it('stacks each stereo pair on a mono track while advancing only after the complete sound', async () => {
    const target = (await runHelper('2024.3.1', ['--session'], { monoTarget: true })).result.target!
    const lengths = [48000, 24000]
    const timeline: { start: string; end: string }[] = []
    let position = 900, previous: { start: string; end: string } | undefined
    const serve = lengths.map((frames, index) => {
      const cursor = { position: String(position), previous }
      previous = { start: String(position), end: String(position + frames) }
      timeline.push({ start: previous.end, end: previous.end }, { start: previous.end, end: previous.end })
      position += frames
      return ['--stack', JSON.stringify(['L', 'R'].map(channel => `/Sessions/Film/Audio Files/${index}.${channel}.wav`)),
        '48000', '24', '1', '4', target.token, String(frames), '0', String(frames),
        JSON.stringify(Array.from({ length: 2 }, () => ({ bytes: 100, sha256: 'a'.repeat(64) }))), JSON.stringify(cursor)]
    })
    const { replies, nativeCalls } = await runHelper('2024.3.1', [], { serve, timeline, monoTarget: true })
    expect(replies.every(reply => reply.result.message && !reply.result.error)).toBe(true)
    const sends = nativeCalls.filter(args => args[0] !== '--authorize')
    expect(sends.map(args => args[3])).toEqual(['0', '-48000', '0', '-24000'])
    expect(sends.map(args => args[1])).toEqual(['48000', '48000', '24000', '24000'])
  })

  it('uses exact explicit destination positions for modern Pro Tools without capping clips to its selection', async () => {
    const target = (await runHelper('2026.4', ['--session'], { selectionEnd: '1200' })).result.target!
    const serve = [900, 48900].map((position, index) => [source, '48000', '24', '2', '3', target.token,
      '48000', '0', '48000', JSON.stringify([{ bytes: 100, sha256: 'a'.repeat(64) }]),
      JSON.stringify({ position: String(position), ...(index ? { previous: { start: '900', end: '48900' } } : {}) })])
    const { replies, requests } = await runHelper('2026.4', [], { serve, selectionEnd: '1200', timeline: [{ start: '48900', end: '48900' }] })
    expect(replies.every(reply => reply.result.message && !reply.result.error)).toBe(true)
    expect(requests.filter(request => request.command === 124).map(request => request.body.dst_location_data)).toEqual(
      [900, 48900].map(position => ({ location_type: 'SLType_Start', location: { time_type: 'TLType_Samples', location: String(position) } })))
    expect(requests.some(request => request.command === 127)).toBe(false)
  })

  it.each(['cursor', 'track', 'session', 'selection'] as const)('refuses the next sequence item after a foreign %s change', async change => {
    const target = (await runHelper('2024.3.1', ['--session'])).result.target!
    const serve = [900, 48900].map((position, index) => [source, '48000', '24', '2', '3', target.token,
      '48000', '0', '48000', JSON.stringify([{ bytes: 100, sha256: 'a'.repeat(64) }]),
      JSON.stringify({ position: String(position), ...(index ? { previous: { start: '900', end: '48900' } } : {}) })])
    const { replies, nativeCalls } = await runHelper('2024.3.1', [], { serve, changedAfterChannel: change })
    expect(replies[0].result.message).toBeTruthy()
    expect(replies[1].result.error).toBeTruthy()
    expect(nativeCalls.filter(args => args[0] !== '--authorize')).toHaveLength(1)
  })
  it('keeps one connection and registration across persistent inspections, with independent reads in parallel', async () => {
    const { replies, requests, connections, concurrentReads } = await runHelper('2024.3.1', [], {
      serve: [['--session'], ['--session-path'], ['--session']], delayedReads: true
    })
    expect(replies.map(reply => reply.id)).toEqual([1, 2, 3])
    expect(replies[0].result.target?.token).toBe(replies[2].result.target?.token)
    expect(replies[1].result.sessionPath).toBe('/Sessions/Film/Film.ptx')
    expect(connections).toBe(1)
    expect(requests.filter(request => request.command === 70)).toHaveLength(1)
    expect(requests.filter(request => request.command === 13)).toHaveLength(1)
    expect(concurrentReads).toBe(7)
  })

  it('reconnects once for a failed read-only inspection', async () => {
    const { result, connections, requests } = await runHelper('2024.3.1', [], {
      serve: [['--session-path']], failFirstRead: true
    })
    expect(result.sessionPath).toBe('/Sessions/Film/Film.ptx')
    expect(connections).toBe(2)
    expect(requests.filter(request => request.command === 70)).toHaveLength(2)
  })

  it('never replays a failed persistent placement and resets uncertainty for the next inspection', async () => {
    const target = (await runHelper('2024.3.1', ['--session'])).result.target!
    const args = [source, '48000', '24', '2', '3', target.token, '48000']
    const { replies, nativeCalls, connections } = await runHelper('2024.3.1', [], {
      serve: [args, ['--session']], nativeTimeout: true
    })
    expect(replies[0].result.error).toContain('Check the Pro Tools Clip List')
    expect(replies[0].result.retryable).toBe(false)
    expect(replies[1].result.target?.token).toBe(target.token)
    expect(nativeCalls.filter(args => args[0] !== '--authorize')).toHaveLength(1)
    expect(connections).toBe(1)
  })

  it('reports final verification and only confirmed channel placements without altering its result protocol', async () => {
    const { result, progress } = await stackChannels(3)
    expect(result.message).toContain('Placed 3 channels')
    expect(progress.some(update => update.phase === 'verify' && update.completed === 100 && update.total === 100)).toBe(true)
    expect(progress.filter(update => update.message.startsWith('Confirmed')).map(update => update.completed)).toEqual([1, 2, 3])
  })
  it('makes a fresh copy when Pro Tools references different bytes under the same basename', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests, copies } = await runHelper('2026.4.0',
      ['/tmp/clip.wav', '48000', '24', '2', '3', target.token, '48000'], { wrongIdentity: 'first' })
    expect(result.message).toContain('Placed')
    expect(copies).toHaveLength(1)
    const imports = requests.filter(request => request.command === 123)
    expect(imports).toHaveLength(2)
    expect(imports[1].body.file_list).toEqual([copies[0]])
    expect(requests.filter(request => request.command === 124)).toHaveLength(1)
  })

  it('never spots an unverifiable reference, even when the fresh-copy import is also wrong', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests, copies } = await runHelper('2026.4.0',
      ['/tmp/clip.wav', '48000', '24', '2', '3', target.token, '48000'], { wrongIdentity: 'always' })
    expect(result.error).toContain('unverified media reference')
    expect(result.retryable).toBe(false)
    expect(copies).toHaveLength(1)
    expect(requests.some(request => request.command === 124)).toBe(false)
  })

  it('reimports only the uncertain stacked channel without duplicating earlier placements', async () => {
    const { result, requests, copies } = await stackChannels(3, { wrongIdentity: 'first' }, '2026.4.0')
    expect(result.message).toContain('Placed 3 channels')
    expect(copies).toHaveLength(1)
    expect(requests.filter(request => request.command === 123)).toHaveLength(4)
    expect(requests.filter(request => request.command === 124)).toHaveLength(3)
  })

  it('refuses a legacy reference whose content differs from the prepared fingerprint', async () => {
    const target = (await runHelper('2024.3.1', ['--session'])).result.target!
    const { result, nativeCalls } = await runHelper('2024.3.1',
      [source, '48000', '24', '2', '3', target.token, '48000', '0', '48000',
        JSON.stringify([{ bytes: 100, sha256: 'b'.repeat(64) }])])
    expect(result.error).toContain('identity')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([])
  })

  it('adds existing session media directly without copying or changing the referenced file path', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests } = await runHelper('2026.4.0',
      [source, '48000', '24', '2', '3', target.token, '48000'])
    expect(result.message).toContain('Placed')
    expect(requests.find(request => request.command === 123)?.body).toEqual({
      file_list: [source], audio_operations: 'AOperations_AddAudio'
    })
  })

  it('forces an external-media copy into the current session Audio Files directory', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests } = await runHelper('2026.4.0',
      ['/tmp/external.wav', '48000', '24', '2', '3', target.token, '48000'])
    expect(result.message).toContain('Placed')
    expect(requests.find(request => request.command === 123)?.body).toMatchObject({
      audio_operations: 'AOperations_CopyAudio', destination_path: '/Sessions/Film/Audio Files'
    })
  })

  it('refuses timeline placement if Pro Tools reports media in a different session folder', async () => {
    const target = (await runHelper('2026.4.0', ['--session'])).result.target!
    const { result, requests } = await runHelper('2026.4.0',
      ['/tmp/external.wav', '48000', '24', '2', '3', target.token, '48000'], { wrongDestination: true })
    expect(result.error).toContain('session Audio Files')
    expect(result.retryable).toBe(false)
    expect(requests.some(request => request.command === 124)).toBe(false)
  })

  it('sends source-region boundaries against the whole legacy WAV for editable handles', async () => {
    const target = (await runHelper('2024.3.1', ['--session'], { selectionEnd: '1900' })).result.target!
    const { result, nativeCalls } = await runHelper('2024.3.1',
      [source, '48000', '24', '2', '3', target.token, '48000', '200', '4200'], { selectionEnd: '1900' })
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '1200', '321', '0', '200']])
  })

  it('keeps handles for each stacked channel and offsets by the visible region length', async () => {
    const { result, paths, nativeCalls } = await stackChannels(3, { sourceRegion: { start: 200, end: 4200 },
      selectionEnd: '1900', selectionAfterChannel: 'end' })
    expect(result.message).toContain('Placed 3 channels')
    expect(nativeCalls.slice(1)).toEqual(paths.map((path, i) =>
      [path, '1200', '321', i ? '-1000' : '0', '200']))
  })

  it('creates modern mono regions from full imported files before stacking them', async () => {
    const { result, requests } = await stackChannels(3, { sourceRegion: { start: 200, end: 4200 },
      selectionEnd: '1900', selectionAfterChannel: 'range' }, '2026.4.0')
    expect(result.message).toContain('Placed 3 channels')
    const creations = requests.filter(request => request.command === 127)
    expect(creations).toHaveLength(3)
    for (const [i, creation] of creations.entries()) expect(creation.body).toMatchObject({ clip_list: [{
      channel_format: 'SFormat_Mono', clip_info: [{ file_id: `media-${i}`,
        src_start_point: { position: 200 }, src_end_point: { position: 1200 } }]
    }] })
    expect(requests.filter(request => request.command === 124).map(request => request.body.src_clips))
      .toEqual([['region-0'], ['region-1'], ['region-2']])
  })

  it('rejects source-region bounds beyond the declared full media before sending', async () => {
    const target = (await runHelper('2024.3.1', ['--session'])).result.target!
    const { result, nativeCalls } = await runHelper('2024.3.1',
      [source, '48000', '24', '2', '3', target.token, '48000', '200', '48001'])
    expect(result.error).toContain('Invalid source region')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([])
  })

  it('exposes both selection bounds and changes the token when only the end moves', async () => {
    const a = (await runHelper('2024.3.1', ['--session'], { selectionEnd: '96900' })).result.target!
    const b = (await runHelper('2024.3.1', ['--session'], { selectionEnd: '96901' })).result.target!
    expect(a).toMatchObject({ position: '900', selectionEnd: '96900' })
    expect(a.token).not.toBe(b.token)
  })

  it('spots capped media at the beginning of a time selection', async () => {
    const { result, nativeCalls } = await place({ selectionEnd: '24900' }, source, '24000')
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '24000', '321']])
  })

  it('limits only the legacy region while referencing the complete media file', async () => {
    const { result, nativeCalls } = await place({ selectionEnd: '24900' })
    expect(result.message).toContain('Placed')
    expect(nativeCalls).toEqual([['--authorize'], [source, '24000', '321']])
  })

  it('rechecks a selection-end change after authorization before sending audio', async () => {
    const { result, nativeCalls } = await place({ selectionEnd: '96900', targetChanged: 'selection' })
    expect(result.error).toContain('target changed')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([['--authorize']])
  })

  it.each(['range', 'end'] as const)('keeps a short clip anchored inside a longer fill when Spot leaves a %s', async selectionAfterChannel => {
    const { result, nativeCalls } = await stackChannels(3, { selectionEnd: '96900', selectionAfterChannel })
    expect(result.message).toContain('Placed 3 channels')
    expect(nativeCalls.slice(1).map(args => args[1])).toEqual(['48000', '48000', '48000'])
    expect(nativeCalls.slice(1).map(args => args[3])).toEqual(selectionAfterChannel === 'end'
      ? ['0', '-48000', '-48000'] : ['0', '0', '0'])
  })

  it('stops stacked fill when the user changes only the original selection end', async () => {
    const { result, nativeCalls } = await stackChannels(3, { selectionEnd: '96900', changedAfterChannel: 'selection' })
    expect(result.error).toContain('1 of 3 channels confirmed')
    expect(result.retryable).toBe(false)
    expect(nativeCalls).toHaveLength(2)
  })

  it('preserves the selected start for modern PTSL fill placement', async () => {
    const target = (await runHelper('2026.4.0', ['--session'], { selectionEnd: '24900' })).result.target!
    const { result, requests } = await runHelper('2026.4.0',
      ['/tmp/fill.wav', '48000', '24', '2', '3', target.token, '48000'], { selectionEnd: '24900' })
    expect(result.message).toContain('Placed on FX 1')
    const creation = requests.find(request => request.command === 127)!
    expect(creation.body).toMatchObject({ clip_list: [{ channel_format: 'SFormat_Stereo', clip_info: [
      { file_id: 'media-0', src_start_point: { position: 0 }, src_end_point: { position: 24000 } },
      { file_id: 'media-0', src_start_point: { position: 0 }, src_end_point: { position: 24000 } }
    ] }] })
    expect(requests.find(request => request.command === 124)?.body).toMatchObject({
      src_clips: ['region-0'], dst_location_data: { location: { location: '900' } }
    })
  })

  it.each([2, 3, 8])('stacks %s discrete channels in source order on the same mono insertion', async count => {
    const { result, paths, nativeCalls } = await stackChannels(count, { selectionAfterChannel: 'range' })
    expect(result.message).toContain(`Placed ${count} channels`)
    expect(nativeCalls[0]).toEqual(['--authorize'])
    expect(nativeCalls.slice(1)).toEqual(paths.map(path => [path, '48000', '321', '0']))
  })

  it('compensates only for its own cursor moving to the end of the previous channel', async () => {
    const { result, paths, nativeCalls } = await stackChannels(2, { selectionAfterChannel: 'end' })
    expect(result.message).toContain('at sample 900')
    expect(nativeCalls.slice(1)).toEqual([
      [paths[0], '48000', '321', '0'], [paths[1], '48000', '321', '-48000']
    ])
  })

  it.each(['cursor', 'track', 'session'] as const)('stops after a %s change between channels without permitting a duplicate retry', async changedAfterChannel => {
    const { result, nativeCalls } = await stackChannels(3, { changedAfterChannel })
    expect(result.error).toContain('1 of 3 channels confirmed')
    expect(result.retryable).toBe(false)
    expect(nativeCalls).toHaveLength(2)
  })

  it('keeps consent rejection retryable before sending the first channel', async () => {
    const { result, nativeCalls } = await stackChannels(2, { denied: true })
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([['--authorize']])
  })

  it('checks every channel stays in Audio Files before authorizing or sending any', async () => {
    const { result, nativeCalls } = await stackChannels(3, { escapedChannel: 2 })
    expect(result.error).toContain('Audio Files')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([])
  })

  it('rechecks the original target after consent before sending the first stacked channel', async () => {
    const { result, nativeCalls } = await stackChannels(2, { targetChanged: 'cursor' })
    expect(result.error).toContain('target changed')
    expect(result.retryable).toBe(true)
    expect(nativeCalls).toEqual([['--authorize']])
  })

  it.each([{ failChannel: 2 }, { rejectChannel: 2 }])('reports partial placement and sends no later channels after failure: %j', async options => {
    const { result, nativeCalls } = await stackChannels(3, options)
    expect(result.error).toContain('1 of 3 channels confirmed')
    expect(result.retryable).toBe(false)
    expect(nativeCalls).toHaveLength(3)
  })

  it('places modern PTSL mono clips individually at the same explicit sample and track', async () => {
    const { result, requests, nativeCalls } = await stackChannels(3, { selectionAfterChannel: 'end' }, '2026.4.0')
    expect(result.message).toContain('Placed 3 channels')
    expect(nativeCalls).toEqual([])
    const placements = requests.filter(request => request.command === 124)
    expect(placements).toHaveLength(3)
    for (const placement of placements) expect(placement.body).toMatchObject({ dst_track_id: 'track-0',
      dst_location_data: { location: { time_type: 'TLType_Samples', location: '900' } } })
  })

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
