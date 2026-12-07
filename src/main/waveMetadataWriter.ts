import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, open, unlink, type FileHandle } from 'node:fs/promises'
import { promisify } from 'node:util'
import { XMLSerializer } from '@xmldom/xmldom'
import {
  decodeSmedDocument,
  encodeSmedDocument,
  metadataXml,
  readCatalogMedia
} from './mediaMetadata'
import { editableMetadata, METADATA_FIELDS, type EditableMetadata } from '../shared/metadataEditing'

interface Chunk {
  id: string
  offset: number
  length: number
  end: number
}
interface Wave {
  chunks: Chunk[]
  end: number
  size: number
  rf64: boolean
}
const MAX_TAG = 4 * 1024 * 1024
const run = promisify(execFile)

export async function copyMetadataFile(source: string, destination: string): Promise<void> {
  if (process.platform !== 'darwin') {
    await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    return
  }
  // macOS's native copier retains Finder attributes, resource forks and ACLs.
  // Reserve the owned destination exclusively before letting ditto fill it.
  const reservation = await open(destination, 'wx', 0o600)
  await reservation.close()
  try {
    await run('/usr/bin/ditto', ['--rsrc', '--extattr', '--acl', source, destination], {
      maxBuffer: 256 * 1024
    })
  } catch (error) {
    await unlink(destination).catch(() => {})
    throw error
  }
}

async function read(file: FileHandle, size: number, position: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size)
  let used = 0
  while (used < size) {
    const result = await file.read(bytes, used, size - used, position + used)
    if (!result.bytesRead) throw new Error('The WAV is truncated.')
    used += result.bytesRead
  }
  return bytes
}

async function write(file: FileHandle, bytes: Buffer, position: number): Promise<void> {
  let used = 0
  while (used < bytes.length) {
    const result = await file.write(bytes, used, bytes.length - used, position + used)
    if (!result.bytesWritten) throw new Error('Could not write WAV metadata.')
    used += result.bytesWritten
  }
}

async function scan(file: FileHandle): Promise<Wave> {
  const size = (await file.stat()).size
  const head = await read(file, 12, 0)
  const rf64 = head.toString('ascii', 0, 4) === 'RF64'
  if ((!rf64 && head.toString('ascii', 0, 4) !== 'RIFF') || head.toString('ascii', 8) !== 'WAVE')
    throw new Error('Metadata editing requires a RIFF/RF64 WAV or BWF file.')
  const declaredSize = head.readUInt32LE(4)
  // A legacy RIFF convention stores the total file size instead of size - 8.
  // Accept that exact discrepancy only; every chunk must still fit completely.
  // Metadata changes emit the standard size. Payload bounds remain strict below.
  let missingDeclaredPad = false
  const containerEnd = (value: number): number => {
    if (!Number.isSafeInteger(value) || value > size + 1) throw new Error('Invalid WAV chunk boundaries.')
    // Some headers count the absent final pad. Confirm this allowance after scanning.
    if (value === size + 1) { missingDeclaredPad = true; return size }
    return value
  }
  let end = containerEnd(rf64 || declaredSize === size ? size : declaredSize + 8)
  let dataSize: number | undefined
  const large = new Map<string, number[]>()
  const chunks: Chunk[] = []
  for (let offset = 12; offset < end;) {
    if (chunks.length >= 256 || offset + 8 > end || end > size)
      throw new Error('Invalid WAV chunk boundaries.')
    const header = await read(file, 8, offset)
    const id = header.toString('ascii', 0, 4)
    let length = header.readUInt32LE(4)
    if (rf64 && length === 0xffffffff) {
      const extended = id === 'data' ? dataSize : large.get(id)?.shift()
      if (extended === undefined) throw new Error('Missing RF64 chunk size.')
      length = extended
    }
    const payloadEnd = offset + 8 + length
    const paddedEnd = payloadEnd + (length % 2)
    if (!Number.isSafeInteger(paddedEnd) || payloadEnd > end) throw new Error('Invalid WAV chunk size.')
    // Some writers omit only the final alignment byte. Its complete payload is
    // unambiguous at the RIFF boundary; never borrow a missing payload byte from a trailer.
    const next = payloadEnd === end ? payloadEnd : paddedEnd
    if (id === 'ds64' && rf64) {
      if (chunks.length || length < 28 || length > MAX_TAG) throw new Error('Invalid RF64 header.')
      const bytes = await read(file, length, offset + 8)
      end = containerEnd(Number(bytes.readBigUInt64LE(0)) + 8)
      dataSize = Number(bytes.readBigUInt64LE(8))
      const count = bytes.readUInt32LE(24)
      if (
        !Number.isSafeInteger(end) ||
        !Number.isSafeInteger(dataSize) ||
        end > size ||
        end < next ||
        count > 256 ||
        28 + count * 12 > length
      )
        throw new Error('Invalid RF64 size table.')
      for (let i = 0; i < count; i++) {
        const at = 28 + i * 12
        const key = bytes.toString('ascii', at, at + 4)
        const value = Number(bytes.readBigUInt64LE(at + 4))
        if (!Number.isSafeInteger(value)) throw new Error('RF64 chunk is too large.')
        large.set(key, [...(large.get(key) ?? []), value])
      }
    }
    chunks.push({ id, offset, length, end: next })
    offset = next
  }
  const final = chunks.at(-1)
  if (missingDeclaredPad && (!final || final.length % 2 !== 1 || final.offset + 8 + final.length !== end))
    throw new Error('Invalid WAV chunk size.')
  if (
    end > size ||
    (rf64 && chunks[0]?.id !== 'ds64') ||
    chunks.filter((chunk) => chunk.id === 'fmt ').length !== 1 ||
    chunks.filter((chunk) => chunk.id === 'data').length !== 1
  )
    throw new Error('The WAV must have one format and one audio data chunk.')
  return { chunks, end, size, rf64 }
}

function chunk(id: string, bytes: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.write(id)
  head.writeUInt32LE(bytes.length, 4)
  return Buffer.concat([head, bytes, Buffer.alloc(bytes.length % 2)])
}

function child(parent: Element, name: string): Element {
  for (let node = parent.firstChild; node; node = node.nextSibling)
    if (node.nodeType === 1 && (node as Element).localName.toLowerCase() === name.toLowerCase())
      return node as Element
  const node = parent.ownerDocument!.createElement(name)
  parent.appendChild(node)
  return node
}
function field(parent: Element, name: string, value: string): void {
  let found = false
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1 && (node as Element).localName.toLowerCase() === name.toLowerCase()) {
      node.textContent = value
      found = true
    }
  }
  if (!found) child(parent, name).textContent = value
}

async function replacements(
  file: FileHandle,
  wave: Wave,
  fields: EditableMetadata,
  source: string
): Promise<Map<string, Buffer>> {
  const existing = async (id: string): Promise<Buffer | undefined> => {
    const matches = wave.chunks.filter((chunk) => chunk.id === id)
    if (matches.length > 1) throw new Error(`Cannot safely edit duplicate ${id} metadata.`)
    const entry = matches[0]
    if (!entry) return undefined
    if (entry.length > MAX_TAG) throw new Error(`${id} metadata is too large to edit safely.`)
    return read(file, entry.length, entry.offset + 8)
  }
  const metadata = (await readCatalogMedia(source, wave.size)).metadata
  const baseline = editableMetadata(metadata)
  const changed = new Set(METADATA_FIELDS.filter((field) => fields[field] !== baseline[field]))
  if (!changed.size) return new Map()
  const categoryUnchanged = !changed.has('category')
  const category = categoryUnchanged ? (metadata.category ?? '') : fields.category
  const subcategory = categoryUnchanged ? (metadata.subcategory ?? '') : ''
  const bext = (await existing('bext')) ?? Buffer.alloc(602)
  if (bext.length < 602) throw new Error('Cannot safely edit truncated BWF metadata.')
  if (changed.has('description')) {
    if (Buffer.byteLength(fields.description) > 256)
      throw new Error('BWF description exceeds 256 UTF-8 bytes.')
    bext.fill(0, 0, 256)
    Buffer.from(fields.description).copy(bext)
  }

  const oldXml = await existing('iXML')
  const xml = metadataXml(oldXml ?? Buffer.from('<BWFXML/>'))
  if (!xml || xml.documentElement.localName !== 'BWFXML')
    throw new Error('Cannot safely edit malformed iXML metadata.')
  const user = child(xml.documentElement, 'USER')
  if (!oldXml || changed.has('category')) {
    field(user, 'CATEGORY', category)
    field(user, 'SUBCATEGORY', subcategory)
    field(user, 'SUB_CATEGORY', subcategory)
  }
  if (!oldXml || changed.has('library')) field(user, 'LIBRARY', fields.library)
  if (!oldXml || changed.has('source')) field(user, 'SOURCE', fields.source)
  if (!oldXml || changed.has('description')) {
    field(child(xml.documentElement, 'BWF'), 'BWF_DESCRIPTION', fields.description)
    // Keep an existing legacy BEXT alias in sync without adding another alias.
    for (let node = xml.documentElement.firstChild; node; node = node.nextSibling)
      if (node.nodeType === 1 && (node as Element).localName === 'BEXT')
        field(node as Element, 'BWF_DESCRIPTION', fields.description)
  }

  const oldSmed = await existing('SMED')
  const smed = oldSmed ? decodeSmedDocument(oldSmed) : metadataXml(Buffer.from('<MAGIC/>'))
  if (!smed) throw new Error('Cannot safely edit malformed Soundminer metadata.')
  if (!oldSmed || changed.has('library')) field(smed.documentElement, 'Library', fields.library)
  if (!oldSmed || changed.has('source')) field(smed.documentElement, 'Source', fields.source)
  if (!oldSmed || changed.has('category')) {
    field(smed.documentElement, 'Category', category)
    field(smed.documentElement, 'Subcategory', subcategory)
    field(smed.documentElement, '_FlatCategory', fields.category)
  }
  if (!oldSmed || changed.has('description')) {
    field(smed.documentElement, 'BWDescription', fields.description)
    field(smed.documentElement, 'Description', fields.description)
  }
  const empty = new Set<string>()
  for (let node = smed.documentElement.firstChild; node; node = node.nextSibling)
    if (
      node.nodeType === 1 &&
      (node as Element).localName.toLowerCase() === 'slipsound_empty_fields'
    )
      for (const name of (node.textContent ?? '').split(','))
        if (['description', 'library', 'source', 'category'].includes(name)) empty.add(name)
  for (const name of ['description', 'library', 'source', 'category'] as const)
    if (!oldSmed || changed.has(name)) {
      if (fields[name]) empty.delete(name)
      else empty.add(name)
    }
  field(smed.documentElement, 'SLIPSOUND_EMPTY_FIELDS', [...empty].join(','))

  // INFO is standard RIFF interoperability; retain every unrelated INFO entry.
  const infoEntries: Buffer[] = []
  const infoValues = new Map<string, string>()
  if (changed.has('library')) infoValues.set('IPRD', fields.library)
  if (changed.has('source')) infoValues.set('ISRC', fields.source)
  if (changed.has('category')) infoValues.set('IGNR', fields.category)
  for (const entry of wave.chunks.filter((entry) => entry.id === 'LIST')) {
    if (entry.length < 4) continue
    const type = await read(file, 4, entry.offset + 8)
    if (type.toString() !== 'INFO') continue
    if (entry.length > MAX_TAG) throw new Error('RIFF INFO is too large to edit safely.')
    const data = await read(file, entry.length, entry.offset + 8)
    for (let at = 4; at < data.length;) {
      if (at + 8 > data.length) throw new Error('Invalid RIFF INFO metadata.')
      const length = data.readUInt32LE(at + 4)
      const end = at + 8 + length + (length % 2)
      if (end > data.length) throw new Error('Invalid RIFF INFO field.')
      if (!infoValues.has(data.toString('ascii', at, at + 4)))
        infoEntries.push(data.subarray(at, end))
      at = end
    }
  }
  for (const [id, value] of infoValues) infoEntries.push(chunk(id, Buffer.from(value + '\0')))
  const xmlBytes = Buffer.from(new XMLSerializer().serializeToString(xml))
  const smedBytes = encodeSmedDocument(smed)
  if (xmlBytes.length > 256 * 1024 || smedBytes.length > MAX_TAG)
    throw new Error('The edited metadata exceeds the supported iXML or Soundminer size limit.')
  return new Map([
    ['bext', chunk('bext', bext)],
    ['iXML', chunk('iXML', xmlBytes)],
    ['SMED', chunk('SMED', smedBytes)],
    ['INFO', chunk('LIST', Buffer.concat([Buffer.from('INFO'), ...infoEntries]))]
  ])
}

async function copyRange(
  input: FileHandle,
  output: FileHandle | undefined,
  from: number,
  to: number,
  position: number,
  hash?: ReturnType<typeof createHash>
): Promise<number> {
  const buffer = Buffer.alloc(Math.min(1024 * 1024, to - from))
  for (let at = from; at < to;) {
    const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, to - at), at)
    if (!bytesRead) throw new Error('The WAV changed or was truncated during metadata editing.')
    const bytes = buffer.subarray(0, bytesRead)
    hash?.update(bytes)
    if (output) await write(output, bytes, position)
    position += bytesRead
    at += bytesRead
  }
  return position
}

// The source is a protected backup, never the original. PCM and unknown chunks
// are copied byte-for-byte; no decoder or audio encoder participates in the edit.
export async function validateWaveMetadataEdit(source: string, fields: EditableMetadata): Promise<void> {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { await replacements(file, await scan(file), fields, source) }
  finally { await file.close() }
}

export async function writeWaveMetadata(
  source: string,
  destination: string,
  fields: EditableMetadata
): Promise<void> {
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW)
  let output: FileHandle | undefined
  try {
    await copyMetadataFile(source, destination)
    output = await open(destination, 'r+')
    const wave = await scan(input)
    const tags = await replacements(input, wave, fields, source)
    const edited = tags.size > 0
    const rewriteInfo = tags.has('INFO')
    const originalAudio = createHash('sha256')
    const header = await read(input, 12, 0)
    await write(output, header, 0)
    let position = 12
    for (const entry of wave.chunks) {
      let id = entry.id
      if (
        id === 'LIST' &&
        entry.length >= 4 &&
        (await read(input, 4, entry.offset + 8)).toString() === 'INFO'
      )
        id = 'INFO'
      const tag = tags.get(id)
      if (tag) {
        await write(output, tag, position)
        position += tag.length
        tags.delete(id)
      } else if (id !== 'INFO' || !rewriteInfo) {
        if (entry.id === 'data') {
          // Audio identity covers samples, not the RIFF header or alignment padding.
          position = await copyRange(input, output, entry.offset, entry.offset + 8, position)
          position = await copyRange(input, output, entry.offset + 8, entry.offset + 8 + entry.length, position, originalAudio)
          position = await copyRange(input, output, entry.offset + 8 + entry.length, entry.end, position)
        } else position = await copyRange(input, output, entry.offset, entry.end, position)
        if (edited && entry.length % 2 && entry.end === entry.offset + 8 + entry.length) {
          await write(output, Buffer.alloc(1), position)
          position++
        }
      }
    }
    for (const tag of tags.values()) {
      await write(output, tag, position)
      position += tag.length
    }
    const riffEnd = position
    const finalSize = await copyRange(input, output, wave.end, wave.size, position)
    if (edited && wave.rf64) {
      const size = Buffer.alloc(8)
      size.writeBigUInt64LE(BigInt(riffEnd - 8))
      await write(output, size, 20)
    } else if (edited) {
      if (riffEnd - 8 > 0xffffffff) throw new Error('The edited file exceeds the RIFF size limit.')
      header.writeUInt32LE(riffEnd - 8, 4)
      await write(output, header, 0)
    }
    await output.truncate(finalSize)
    await output.sync()
    const check = await open(destination, 'r')
    try {
      const result = await scan(check)
      const audio = result.chunks.find((chunk) => chunk.id === 'data')!
      const actualAudio = createHash('sha256')
      await copyRange(check, undefined, audio.offset + 8, audio.offset + 8 + audio.length, 0, actualAudio)
      if (actualAudio.digest('hex') !== originalAudio.digest('hex'))
        throw new Error('Audio verification failed. The original has not been replaced.')
      const readBack = editableMetadata((await readCatalogMedia(destination, result.size)).metadata)
      if (JSON.stringify(readBack) !== JSON.stringify(fields))
        throw new Error('The file did not retain all four metadata fields.')
    } finally {
      await check.close()
    }
  } finally {
    await input.close()
    await output?.close()
  }
}
