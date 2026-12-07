import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: state.lookup }))
vi.mock('node:https', () => ({ request: state.request }))
const { openWebAudio, publicAudioAddress } = await import('./webDownload')
beforeEach(() => { vi.clearAllMocks(); state.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }]) })
afterEach(() => vi.restoreAllMocks())

it.each(['0.0.0.0', '10.1.2.3', '100.64.1.1', '127.0.0.1', '169.254.169.254', '172.16.2.3', '192.168.1.2',
  '192.0.2.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1', '2001:db8::1'])('blocks private/special audio destination %s', address => {
  expect(publicAudioAddress(address)).toBe(false)
})

it.each(['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888'])('accepts public destination %s', address => {
  expect(publicAudioAddress(address)).toBe(true)
})

function responses(values: { status: number; location?: string }[]): void {
  state.request.mockImplementation((_url, _options, callback) => {
    const request = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), end: (): void => {
      const value = values.shift()!
      const message = Object.assign(new PassThrough(), { statusCode: value.status, headers: { location: value.location } })
      queueMicrotask(() => callback(message as unknown as IncomingMessage))
    } })
    return request
  })
}

it('pins the validated DNS address while retaining the original HTTPS host', async () => {
  responses([{ status: 200 }])
  const result = await openWebAudio('https://audio.example.org/clip.wav', new AbortController().signal)
  const [url, options] = state.request.mock.calls[0]
  expect(url.hostname).toBe('audio.example.org')
  const callback = vi.fn(); options.lookup('audio.example.org', {}, callback)
  expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4)
  expect(options.agent).toBe(false)
  result.response.destroy()
})

it('sends a Freesound bearer only to its initial download API and strips it from CDN redirects', async () => {
  responses([{ status: 302, location: 'https://cdn.freesound.org/originals/wind.wav' }, { status: 200 }])
  const token = 'OnlyForFreesound123'
  const opened = await openWebAudio('https://freesound.org/apiv2/sounds/123/download/', new AbortController().signal, { freesoundAccessToken: token })
  expect(state.request.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${token}`)
  expect(state.request.mock.calls[1][1].headers.Authorization).toBeUndefined()
  expect(opened.url).toBe('https://cdn.freesound.org/originals/wind.wav')
  opened.response.destroy()
})

it('allows API content negotiation before downloading original audio through a credential-free CDN redirect', async () => {
  const audio = Buffer.from('original audio bytes')
  state.request.mockImplementation((url, options, callback) => {
    const api = url.hostname === 'freesound.org'
    // Freesound negotiates its JSON API renderer before returning the audio redirect.
    const accepted = options.headers.Accept.split(',').map((value: string) => value.trim().split(';')[0])
    const compatible = accepted.some((value: string) => ['application/json', 'application/*', '*/*'].includes(value))
    const status = api ? (compatible ? 302 : 406) : 200
    const message = Object.assign(new PassThrough(), { statusCode: status, headers: api
      ? { location: 'https://cdn.freesound.org/originals/wind.wav', 'content-type': 'application/json' }
      : { 'content-type': 'audio/wav' } })
    return Object.assign(new EventEmitter(), { setTimeout: vi.fn(), end: (): void => {
      queueMicrotask(() => { callback(message as unknown as IncomingMessage); message.end(api ? undefined : audio) })
    } })
  })
  const opened = await openWebAudio('https://freesound.org/apiv2/sounds/123/download/', new AbortController().signal,
    { freesoundAccessToken: 'OnlyForFreesound123' })
  const received: Buffer[] = []
  for await (const part of opened.response) received.push(Buffer.from(part))
  expect(Buffer.concat(received)).toEqual(audio)
  expect(state.request).toHaveBeenCalledTimes(2)
  expect(state.request.mock.calls[0][1].headers.Authorization).toBe('Bearer OnlyForFreesound123')
  expect(state.request.mock.calls[1][1].headers.Authorization).toBeUndefined()
})

it.each(['https://freesound.org.evil/apiv2/sounds/123/download/', 'https://cdn.freesound.org/wind.wav',
  'https://freesound.org/apiv2/sounds/123/download/?token=wrong', 'https://freesound.org/people/user/sounds/123/'])(
  'rejects bearer use on a noncanonical endpoint: %s', async url => {
    await expect(openWebAudio(url, new AbortController().signal, { freesoundAccessToken: 'Token123' })).rejects.toThrow('authenticated Freesound')
    expect(state.request).not.toHaveBeenCalled()
  })

it('distinguishes a rejected API authorization from an unauthenticated CDN failure', async () => {
  responses([{ status: 401 }])
  await expect(openWebAudio('https://freesound.org/apiv2/sounds/123/download/', new AbortController().signal,
    { freesoundAccessToken: 'Token123' })).rejects.toMatchObject({ status: 401, authenticationRejected: true })
  responses([{ status: 302, location: 'https://cdn.freesound.org/wind.wav' }, { status: 401 }])
  await expect(openWebAudio('https://freesound.org/apiv2/sounds/123/download/', new AbortController().signal,
    { freesoundAccessToken: 'Token123' })).rejects.toMatchObject({ status: 401, authenticationRejected: false })
})

it('validates every redirect and rejects mixed public/private DNS answers', async () => {
  responses([{ status: 302, location: 'https://127.0.0.1/private.wav' }])
  await expect(openWebAudio('https://audio.example.org/clip.wav', new AbortController().signal)).rejects.toThrow('public Internet')
  expect(state.request).toHaveBeenCalledTimes(1)
  state.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }])
  await expect(openWebAudio('https://audio.example.org/clip.wav', new AbortController().signal)).rejects.toThrow('public Internet')
  await expect(openWebAudio('http://audio.example.org/clip.wav', new AbortController().signal)).rejects.toThrow('HTTPS')
})
