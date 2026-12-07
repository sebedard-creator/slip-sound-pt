import { isUtf8 } from 'node:buffer'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { extname } from 'node:path'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { Blowfish } from 'egoroof-blowfish'
import { parseAudioHeader, type AudioMeta } from './audioMeta'
import { mediaDescription, type MediaMetadata } from '../shared/catalog'
import ucsData from './ucs-8.2.1.json'

export const CATALOG_METADATA_VERSION = 9
// Only versions before this boundary included path/filename category guesses.
export const EMBEDDED_CATEGORY_VERSION = 6
export interface CatalogPcm {
  format: number
  bitDepth: number
  frames: number
}

const ucs = new Map(
  Object.entries(ucsData).map(
    ([catId, [category, subcategory]]) =>
      [catId.toLowerCase(), { catId, category, subcategory }] as const
  )
)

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
    umid: version >= 1 && umid.some((byte) => byte !== 0) ? umid.toString('hex') : undefined,
    loudness:
      version >= 2
        ? {
            integrated: level(412),
            range: level(414),
            maxTruePeak: level(416),
            maxMomentary: level(418),
            maxShortTerm: level(420)
          }
        : undefined
  }
}

export function metadataXml(b: Buffer): Document | undefined {
  let xml = b.toString('utf8')
  if (b[0] === 0xff && b[1] === 0xfe) xml = b.toString('utf16le', 2)
  if (b[0] === 0xfe && b[1] === 0xff && b.length % 2 === 0) {
    xml = Buffer.from(b.subarray(2)).swap16().toString('utf16le')
  }
  xml = xml.replace(/\0+$/, '')
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) return undefined
  let invalid = false
  const doc = new DOMParser({
    errorHandler: () => {
      invalid = true
    }
  }).parseFromString(xml, 'text/xml')
  const root = doc.documentElement
  return invalid || !root ? undefined : doc
}

const smedCipher = new Blowfish('u7w58he4746', Blowfish.MODE.ECB, Blowfish.PADDING.NULL)
// Compatibility with the legacy Soundminer metawrapper (Blowfish ECB, public format key).
// Format reference: https://reverseengineering.stackexchange.com/a/26274
export function decodeSmedDocument(b: Buffer): Document | undefined {
  if (b.length < 12 || (b.length - 4) % 8) return undefined
  const length = b.readUInt32BE(0)
  if (!length || length > b.length - 4 || b.length - 4 - length > 7) return undefined
  try {
    // NULL unpadding can also remove the final high byte of UTF-16 XML; the declared length restores it.
    const decoded = Buffer.alloc(length)
    Buffer.from(smedCipher.decode(b.subarray(4), Blowfish.TYPE.UINT8_ARRAY)).copy(decoded)
    const doc = metadataXml(decoded)
    return doc?.documentElement.localName === 'MAGIC' ? doc : undefined
  } catch {
    return undefined
  }
}

export function encodeSmedDocument(doc: Document): Buffer {
  const plain = Buffer.concat([Buffer.from([0xff, 0xfe]),
    Buffer.from(new XMLSerializer().serializeToString(doc), 'utf16le')])
  const encrypted = Buffer.from(smedCipher.encode(plain)).subarray(0, Math.ceil(plain.length / 8) * 8)
  const header = Buffer.alloc(4)
  header.writeUInt32BE(plain.length)
  return Buffer.concat([header, encrypted])
}

function parseSmed(b: Buffer): MediaMetadata | undefined {
  try {
    const root = decodeSmedDocument(b)?.documentElement
    if (!root) return undefined
    const values = new Map<string, string>()
    for (
      let child = root.firstChild, count = 0;
      child && count < 512;
      child = child.nextSibling, count++
    ) {
      if (child.nodeType === 1)
        values.set(
          (child as Element).localName.toLowerCase(),
          (child.textContent ?? '').trim().slice(0, 4096)
        )
    }
    const split = Number(values.get('splitchannels'))
    // Edited empty fields are intentional, rather than absent legacy tags.
    const edited = values.get('slipsound_metadata_version') === '1'
    const empty = new Set((values.get('slipsound_empty_fields') ?? '').split(','))
    return {
      description: empty.has('description')
        ? ''
        : (values.get('description') ?? values.get('bwdescription'))?.trim(),
      library: empty.has('library') ? '' : edited ? values.get('library') ?? '' : values.get('library') || undefined,
      source: empty.has('source') ? '' : edited ? values.get('source') ?? '' : values.get('source') || undefined,
      category: empty.has('category') ? '' : edited ? values.get('category') ?? '' : values.get('category') || values.get('_flatcategory') || undefined,
      subcategory: values.get('subcategory') || undefined,
      splitChannels: Number.isInteger(split) && split >= 2 && split <= 8 ? split : undefined,
      channelLayout: values
        .get('channellayout')
        ?.split('/')
        .map((value) => value.trim())
        .filter(Boolean)
    }
  } catch {
    return undefined
  }
}

function parseIXml(b: Buffer): MediaMetadata | undefined {
  const root = metadataXml(b)?.documentElement
  if (root?.localName !== 'BWFXML') return undefined
  const childElement = (node: Element | undefined, name: string): Element | undefined => {
    if (!node) return undefined
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1 && (child as Element).localName === name) {
        return child as Element
      }
    }
    return undefined
  }
  const field = (node: Element | undefined, name: string): string =>
    (childElement(node, name)?.textContent ?? '').trim().slice(0, 4096)
  const tracks = Array.from(root.getElementsByTagNameNS('*', 'TRACK'))
    .slice(0, 256)
    .map((track) => field(track, 'NAME'))
    .filter(Boolean)
  const user = childElement(root, 'USER')
  const aswg = childElement(root, 'ASWG')
  const userCategory = field(user, 'CATEGORY')
  const aswgCategory = field(aswg, 'category')
  const steinberg = new Map(
    Array.from(root.getElementsByTagNameNS('*', 'ATTR'))
      .slice(0, 256)
      .map((node) => [field(node, 'NAME'), field(node, 'VALUE')])
  )
  return {
    description:
      field(childElement(root, 'BWF'), 'BWF_DESCRIPTION') ||
      field(childElement(root, 'BEXT'), 'BWF_DESCRIPTION') ||
      field(user, 'DESCRIPTION') || undefined,
    library:
      field(user, 'LIBRARY') ||
      field(aswg, 'library') ||
      steinberg.get('MediaLibrary') ||
      undefined,
    source: field(user, 'SOURCE') || undefined,
    category:
      userCategory ||
      aswgCategory ||
      steinberg.get('MediaCategoryPost') ||
      steinberg.get('MusicalCategory') ||
      undefined,
    subcategory:
      (userCategory
        ? field(user, 'SUBCATEGORY') || field(user, 'SUB_CATEGORY')
        : aswgCategory
          ? field(aswg, 'subCategory')
          : '') || undefined,
    ixml: {
      project: field(root, 'PROJECT'),
      scene: field(root, 'SCENE'),
      take: field(root, 'TAKE'),
      note: field(root, 'NOTE'),
      tape: field(root, 'TAPE'),
      catId:
        field(root, 'CATID') ||
        field(user, 'CATID') ||
        field(user, 'CAT_ID') ||
        field(aswg, 'catId'),
      tracks
    }
  }
}

// RIFF INFO uses IPRD for the product/album and ISRC for the original source.
// Explicit Library/Source/Category fields in iXML take precedence over these legacy tags.
// Field reference: https://mediaarea.net/BWFMetaEdit/listinfo
function parseInfo(b: Buffer): Pick<MediaMetadata, 'library' | 'source' | 'category'> {
  const fields: Pick<MediaMetadata, 'library' | 'source' | 'category'> = {}
  if (b.toString('ascii', 0, 4) !== 'INFO') return fields
  let offset = 4
  for (let tags = 0; tags < 256 && offset + 8 <= b.length; tags++) {
    const id = b.toString('ascii', offset, offset + 4)
    const length = b.readUInt32LE(offset + 4)
    const body = offset + 8
    if (length > b.length - body) return {}
    if (id === 'IPRD' || id === 'ISRC' || id === 'IGNR') {
      const value = text(b.subarray(body, body + length)).slice(0, 4096)
      if (value) {
        if (id === 'IPRD') fields.library ??= value
        else if (id === 'ISRC') fields.source ??= value
        else fields.category ??= value
      }
    }
    offset = body + length + (length % 2)
  }
  return fields
}

// Legacy Soundminer SNDM stores Library in ©alb and Category in ©gen.
// Layout reference: https://github.com/JamesHeinrich/getID3/blob/master/getid3/module.audio-video.riff.php
function parseSoundminer(b: Buffer): Pick<MediaMetadata, 'library' | 'category'> {
  const fields: Pick<MediaMetadata, 'library' | 'category'> = {}
  let offset = 0
  for (let tags = 0; tags < 256 && offset < b.length; tags++) {
    if (b.length - offset < 12) return {}
    const size = b.readUInt32BE(offset)
    const length = b.readUInt16BE(offset + 8)
    if (size !== 12 + length || size > b.length - offset) return {}
    const id = b.toString('latin1', offset + 4, offset + 8)
    if (id === '\u00a9alb' || id === '\u00a9gen') {
      const value = text(b.subarray(offset + 12, offset + size)).slice(0, 4096) || undefined
      if (id === '\u00a9alb') fields.library = value
      else fields.category = value
    }
    offset += size
  }
  return offset === b.length ? fields : {}
}

function synchsafe(b: Buffer, offset: number): number | undefined {
  if (offset + 4 > b.length || b.subarray(offset, offset + 4).some((byte) => byte & 0x80))
    return undefined
  return b[offset] * 0x200000 + b[offset + 1] * 0x4000 + b[offset + 2] * 0x80 + b[offset + 3]
}

function undoUnsynchronisation(b: Buffer): Buffer {
  const result = Buffer.alloc(b.length)
  let used = 0
  for (let i = 0; i < b.length; i++) {
    result[used++] = b[i]
    if (b[i] === 0xff && b[i + 1] === 0) i++
  }
  return result.subarray(0, used)
}

function id3Text(b: Buffer): string | undefined {
  if (b.length < 2) return undefined
  const data = b.subarray(1)
  let value: string
  try {
    if (b[0] === 0) value = data.toString('latin1')
    else if (b[0] === 3) value = new TextDecoder('utf-8', { fatal: true }).decode(data)
    else if (b[0] === 2) value = new TextDecoder('utf-16be', { fatal: true }).decode(data)
    else if (
      b[0] === 1 &&
      data.length >= 2 &&
      ((data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0xfe && data[1] === 0xff))
    ) {
      value = new TextDecoder(data[0] === 0xff ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(
        data
      )
    } else return undefined
  } catch {
    return undefined
  }
  return (
    value
      .split('\0')
      .map((part) => part.trim())
      .filter(Boolean)
      .join('; ')
      .slice(0, 4096) || undefined
  )
}

// Soundminer's legacy ID3 mapping: TPE1 = Library, TOAL = Source, TCON = Category.
// TIT3 supplies Description when SMED, BWF and explicit iXML descriptions are absent.
// These have different meanings in music tags, so the caller requires a Soundminer marker.
// Public ID3 text is a fallback for the separately decoded SMED metawrapper.
function parseSoundminerId3(b: Buffer): Pick<MediaMetadata, 'description' | 'library' | 'source' | 'category'> {
  const fields: Pick<MediaMetadata, 'description' | 'library' | 'source' | 'category'> = {}
  const alternatives: Record<string, string | undefined> = {}
  const complete = () => ({
    ...fields,
    library: fields.library || alternatives.TPE2 || alternatives.TOWN
  })
  if (
    b.length < 10 ||
    b.toString('latin1', 0, 3) !== 'ID3' ||
    ![3, 4].includes(b[3]) ||
    b[4] === 0xff
  )
    return fields
  const version = b[3]
  const flags = b[5]
  const size = synchsafe(b, 6)
  const footer = version === 4 && flags & 0x10 ? 10 : 0
  if (flags & (version === 3 ? 0x1f : 0x0f) || size === undefined || size + 10 + footer > b.length)
    return fields
  if (footer && b.toString('latin1', 10 + size, 13 + size) !== '3DI') return fields
  let body = b.subarray(10, 10 + size)
  // v2.3 applies unsynchronisation to the complete tag; v2.4 applies it per frame.
  if (version === 3 && flags & 0x80) body = undoUnsynchronisation(body)
  let offset = 0
  if (flags & 0x40) {
    if (body.length < 4) return {}
    const extension = version === 3 ? body.readUInt32BE(0) : synchsafe(body, 0)
    if (extension === undefined || extension < 6) return {}
    offset = extension + (version === 3 ? 4 : 0)
    if (offset > body.length) return {}
  }
  for (let frames = 0; frames < 256 && offset < body.length; frames++) {
    if (body[offset] === 0)
      return body.subarray(offset).every((byte) => byte === 0) ? complete() : {}
    if (offset + 10 > body.length) return {}
    const id = body.toString('latin1', offset, offset + 4)
    const length = version === 3 ? body.readUInt32BE(offset + 4) : synchsafe(body, offset + 4)
    if (!/^[A-Z0-9]{4}$/.test(id) || length === undefined || length > body.length - offset - 10)
      return {}
    const format = body[offset + 9]
    let value = body.subarray(offset + 10, offset + 10 + length)
    offset += 10 + length
    const key =
      id === 'TPE1' ? 'library' : id === 'TOAL' ? 'source' : id === 'TCON' ? 'category' : id === 'TIT3' ? 'description' : undefined
    // Ignore grouped, compressed/encrypted frames and unknown format flags, without losing frame alignment.
    if (
      (!key && id !== 'TPE2' && id !== 'TOWN') ||
      (version === 3 ? format !== 0 : (format & ~0x03) !== 0)
    )
      continue
    if (version === 4) {
      if (flags & 0x80 || format & 0x02) value = undoUnsynchronisation(value)
      if (format & 0x01) {
        if (synchsafe(value, 0) !== value.length - 4) continue
        value = value.subarray(4)
      }
    }
    if (key) fields[key] ??= id3Text(value)
    else alternatives[id] ??= id3Text(value)
  }
  return offset === body.length ? complete() : {}
}

async function readAt(
  file: FileHandle,
  length: number,
  offset: number,
  head: Buffer
): Promise<Buffer> {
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

async function readWave(
  file: FileHandle,
  size: number,
  head: Buffer,
  metadata: MediaMetadata,
  pcm: Partial<CatalogPcm>
): Promise<AudioMeta> {
  let channels: number | null = null
  let sampleRate: number | null = null
  let byteRate = 0
  let blockAlign = 0
  let dataSize: number | undefined
  let rf64Size: number | undefined
  const legacy: Pick<MediaMetadata, 'library' | 'category'> = {}
  const info: Pick<MediaMetadata, 'library' | 'source' | 'category'> = {}
  const id3: Pick<MediaMetadata, 'description' | 'library' | 'source' | 'category'> = {}
  let smed: MediaMetadata | undefined
  let soundminer = false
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
      const fmt = await readAt(file, Math.min(length, 40), body, head)
      if (fmt.length < 16) break
      channels = fmt.readUInt16LE(2)
      sampleRate = fmt.readUInt32LE(4)
      byteRate = fmt.readUInt32LE(8)
      blockAlign = fmt.readUInt16LE(12)
      pcm.bitDepth = fmt.readUInt16LE(14)
      pcm.format =
        fmt.readUInt16LE(0) === 0xfffe && fmt.length >= 40
          ? fmt.readUInt16LE(24)
          : fmt.readUInt16LE(0)
    } else if (id === 'data') {
      dataSize = length
    } else if (id === 'bext' && !metadata.bwf && length >= 602) {
      metadata.bwf = parseBext(await readAt(file, Math.min(length, 16384), body, head))
    } else if (id === 'iXML' && !metadata.ixml && length <= 256 * 1024) {
      Object.assign(metadata, parseIXml(await readAt(file, length, body, head)))
    } else if (id === 'LIST' && length <= 256 * 1024) {
      const fields = parseInfo(await readAt(file, length, body, head))
      info.library ??= fields.library
      info.source ??= fields.source
      info.category ??= fields.category
    } else if (id === 'SNDM' && length <= 256 * 1024) {
      const fields = parseSoundminer(await readAt(file, length, body, head))
      legacy.library ??= fields.library
      legacy.category ??= fields.category
      soundminer ||= Boolean(fields.library || fields.category)
    } else if ((id === 'ID3 ' || id === 'id3 ') && length <= 256 * 1024) {
      const fields = parseSoundminerId3(await readAt(file, length, body, head))
      id3.library ??= fields.library
      id3.source ??= fields.source
      id3.category ??= fields.category
      id3.description ??= fields.description
    } else if (id === 'SMED') {
      soundminer = true
      if (length <= 4 * 1024 * 1024) smed ??= parseSmed(await readAt(file, length, body, head))
    }
    offset = body + length + (length % 2)
  }
  soundminer ||= /^Soundminer\b/i.test(metadata.bwf?.originator ?? '')
  metadata.library ||= legacy.library || (soundminer ? id3.library : undefined) || info.library
  metadata.source ||= (soundminer ? id3.source : undefined) || info.source
  metadata.category ||= legacy.category || (soundminer ? id3.category : undefined) || info.category
  const description = smed?.description ?? (
    metadata.bwf?.description || metadata.description || (soundminer ? id3.description : undefined)
  )
  if (description !== undefined) metadata.description = description
  if (smed) {
    if (smed.library !== undefined) metadata.library = smed.library
    if (smed.source !== undefined) metadata.source = smed.source
    if (smed.category !== undefined) {
      metadata.category = smed.category
      metadata.subcategory = smed.subcategory
    }
    if (smed.splitChannels) metadata.splitChannels = smed.splitChannels
    if (smed.channelLayout) metadata.channelLayout = smed.channelLayout
  }
  if (dataSize !== undefined && blockAlign > 0 && dataSize % blockAlign === 0)
    pcm.frames = dataSize / blockAlign
  return {
    channels,
    sampleRate,
    duration: byteRate && dataSize !== undefined ? dataSize / byteRate : null
  }
}

export async function readCatalogMedia(
  path: string,
  size: number
): Promise<{ audio: AudioMeta; metadata: MediaMetadata; pcm?: CatalogPcm }> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const ext = extname(path).toLowerCase()
    const isWaveExtension = ext === '.wav' || ext === '.bwf'
    const head = await readAt(
      file,
      Math.min(size, isWaveExtension ? 8192 : 65536),
      0,
      Buffer.alloc(0)
    )
    const metadata: MediaMetadata = {}
    const wave =
      isWaveExtension &&
      head.length >= 12 &&
      ['RIFF', 'RF64'].includes(head.toString('ascii', 0, 4)) &&
      head.toString('ascii', 8, 12) === 'WAVE'
    const pcm: Partial<CatalogPcm> = {}
    const audio = wave
      ? await readWave(file, size, head, metadata, pcm)
      : parseAudioHeader(path, head, size)
    metadata.ucs = ucs.get(metadata.ixml?.catId.toLowerCase() ?? '')
    if (metadata.category === undefined && metadata.ucs) {
      metadata.category = metadata.ucs.category
      metadata.subcategory = metadata.ucs.subcategory
    }
    return {
      audio,
      metadata,
      pcm:
        pcm.format !== undefined && pcm.bitDepth !== undefined && Number.isSafeInteger(pcm.frames)
          ? (pcm as CatalogPcm)
          : undefined
    }
  } finally {
    await file.close()
  }
}

export function searchableMetadata(metadata?: MediaMetadata): string {
  return [
    metadata?.library,
    metadata?.source,
    metadata?.category,
    metadata?.subcategory,
    mediaDescription(metadata),
    metadata?.bwf?.originator,
    metadata?.bwf?.originatorReference,
    metadata?.ixml?.project,
    metadata?.ixml?.scene,
    metadata?.ixml?.take,
    metadata?.ixml?.note,
    metadata?.ixml?.tape,
    ...(metadata?.ixml?.tracks ?? []),
    metadata?.ucs?.catId,
    metadata?.ucs?.category,
    metadata?.ucs?.subcategory
  ]
    .filter(Boolean)
    .join(' ')
}
