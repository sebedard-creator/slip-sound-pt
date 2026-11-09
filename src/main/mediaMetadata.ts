import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { parseAudioHeader, type AudioMeta } from './audioMeta'
import type { MediaMetadata } from '../shared/catalog'
import ucsData from './ucs-8.2.1.json'

const ucs = new Map(Object.entries(ucsData).map(([catId, [category, subcategory]]) =>
  [catId.toLowerCase(), { catId, category, subcategory }] as const
))

function text(bytes: Buffer): string {
  const zero = bytes.indexOf(0)
  const value = zero < 0 ? bytes : bytes.subarray(0, zero)
  return value.toString(isUtf8(value) ? 'utf8' : 'latin1').trim()
}

function parseBext(b: Buffer): MediaMetadata['bwf'] {
  if (b.length < 602) return undefined
  const version = b.readUInt16LE(346)
  const umid = b.subarray(348, 412)
  const level = (offset: number): number | null => {
    const value = b.readInt16LE(offset)
    return value === 0x7fff ? null : value / 100
  }
  return {
    description: text(b.subarray(0, 256)),
    originator: text(b.subarray(256, 288)),
    originatorReference: text(b.subarray(288, 320)),
    originationDate: text(b.subarray(320, 330)),
    originationTime: text(b.subarray(330, 338)),
    timeReference: b.readBigUInt64LE(338).toString(),
    version,
    codingHistory: text(b.subarray(602)),
    umid: version >= 1 && umid.some(byte => byte !== 0) ? umid.toString('hex') : undefined,
    loudness: version >= 2 ? {
      integrated: level(412), range: level(414), maxTruePeak: level(416),
      maxMomentary: level(418), maxShortTerm: level(420)
    } : undefined
  }
}

function parseIXml(b: Buffer): MediaMetadata['ixml'] {
  let xml = b.toString('utf8')
  if (b[0] === 0xff && b[1] === 0xfe) xml = b.toString('utf16le', 2)
  if (b[0] === 0xfe && b[1] === 0xff && b.length % 2 === 0) {
    xml = Buffer.from(b.subarray(2)).swap16().toString('utf16le')
  }
  xml = xml.replace(/\0+$/, '')
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) return undefined
  let invalid = false
  const doc = new DOMParser({
    errorHandler: () => { invalid = true }
  }).parseFromString(xml, 'text/xml')
  const root = doc.documentElement
  if (invalid || root?.localName !== 'BWFXML') return undefined
  const field = (node: Element, name: string): string => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1 && (child as Element).localName === name) {
        return (child.textContent ?? '').trim().slice(0, 4096)
      }
    }
    return ''
  }
  const tracks = Array.from(root.getElementsByTagNameNS('*', 'TRACK')).slice(0, 256)
    .map((track) => field(track, 'NAME')).filter(Boolean)
  return {
    project: field(root, 'PROJECT'), scene: field(root, 'SCENE'), take: field(root, 'TAKE'),
    note: field(root, 'NOTE'), tape: field(root, 'TAPE'), catId: field(root, 'CATID'), tracks
  }
}

async function readAt(file: FileHandle, length: number, offset: number, head: Buffer): Promise<Buffer> {
  if (offset + length <= head.length) return head.subarray(offset, offset + length)
  const b = Buffer.alloc(length)
  let used = 0
  while (used < length) {
    const { bytesRead } = await file.read(b, used, length - used, offset + used)
    if (!bytesRead) break
    used += bytesRead
  }
  return b.subarray(0, used)
}

async function readWave(file: FileHandle, size: number, head: Buffer, metadata: MediaMetadata): Promise<AudioMeta> {
  let channels: number | null = null
  let sampleRate: number | null = null
  let byteRate = 0
  let dataSize: number | undefined
  let rf64Size: number | undefined
  const rf64 = head.toString('ascii', 0, 4) === 'RF64'
  let end = rf64 ? size : Math.min(size, 8 + head.readUInt32LE(4))
  let offset = 12
  for (let chunks = 0; chunks < 256 && offset + 8 <= end; chunks++) {
    const header = await readAt(file, 8, offset, head)
    if (header.length !== 8) break
    const id = header.toString('ascii', 0, 4)
    const declared = header.readUInt32LE(4)
    const length = rf64 && id === 'data' && declared === 0xffffffff ? rf64Size : declared
    const body = offset + 8
    if (length === undefined || length > end - body) break
    if (id === 'ds64' && rf64 && length >= 28) {
      const ds64 = await readAt(file, 28, body, head)
      if (ds64.length !== 28) break
      end = Math.min(size, 8 + Number(ds64.readBigUInt64LE(0)))
      rf64Size = Number(ds64.readBigUInt64LE(8))
    } else if (id === 'fmt ' && length >= 16) {
      const fmt = await readAt(file, 16, body, head)
      if (fmt.length !== 16) break
      channels = fmt.readUInt16LE(2)
      sampleRate = fmt.readUInt32LE(4)
      byteRate = fmt.readUInt32LE(8)
    } else if (id === 'data') {
      dataSize = length
    } else if (id === 'bext' && !metadata.bwf && length >= 602) {
      metadata.bwf = parseBext(await readAt(file, Math.min(length, 16384), body, head))
    } else if (id === 'iXML' && !metadata.ixml && length <= 256 * 1024) {
      metadata.ixml = parseIXml(await readAt(file, length, body, head))
    }
    offset = body + length + (length % 2)
  }
  return { channels, sampleRate, duration: byteRate && dataSize !== undefined ? dataSize / byteRate : null }
}

export async function readCatalogMedia(
  path: string, size: number
): Promise<{ audio: AudioMeta; metadata: MediaMetadata }> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const ext = extname(path).toLowerCase()
    const isWaveExtension = ext === '.wav' || ext === '.bwf'
    const head = await readAt(file, Math.min(size, isWaveExtension ? 8192 : 65536), 0, Buffer.alloc(0))
    const metadata: MediaMetadata = {}
    const wave = isWaveExtension && head.length >= 12 &&
      ['RIFF', 'RF64'].includes(head.toString('ascii', 0, 4)) && head.toString('ascii', 8, 12) === 'WAVE'
    const audio = wave ? await readWave(file, size, head, metadata) : parseAudioHeader(path, head, size)
    const prefix = /^([^_]+)_/.exec(basename(path, extname(path)))?.[1]
    metadata.ucs = ucs.get(metadata.ixml?.catId.toLowerCase() ?? '') ?? ucs.get(prefix?.toLowerCase() ?? '')
    return { audio, metadata }
  } finally {
    await file.close()
  }
}

export function searchableMetadata(metadata?: MediaMetadata): string {
  return [
    metadata?.bwf?.description, metadata?.bwf?.originator, metadata?.bwf?.originatorReference,
    metadata?.ixml?.project, metadata?.ixml?.scene, metadata?.ixml?.take, metadata?.ixml?.note,
    metadata?.ixml?.tape, ...(metadata?.ixml?.tracks ?? []),
    metadata?.ucs?.catId, metadata?.ucs?.category, metadata?.ucs?.subcategory
  ].filter(Boolean).join(' ')
}
