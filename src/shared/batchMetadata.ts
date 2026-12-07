import { METADATA_FIELDS, validateMetadataEdits, type EditableMetadata } from './metadataEditing'

export const BATCH_FIELDS = [...METADATA_FIELDS, 'filename'] as const
export type BatchField = (typeof BATCH_FIELDS)[number]
export type BatchValues = EditableMetadata & { filename: string }
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export type BatchOperation =
  | { kind: 'set'; field: BatchField; value: string }
  | { kind: 'text'; field: BatchField; value: string; mode: 'append' | 'prepend' }
  | { kind: 'copy'; field: BatchField; from: BatchField; mode: 'copy' | 'append' | 'prepend' }
  | { kind: 'number'; field: BatchField; start: number; width: number }
  | { kind: 'remove'; field: BatchField; count: number; side: 'beginning' | 'end' }

export function validateFilenameStem(value: string): void {
  if (
    !value ||
    value === '.' ||
    value === '..' ||
    value.startsWith('.') ||
    /[<>:"/\\|?*]/u.test(value) ||
    /[.\s]$/u.test(value) ||
    Array.from(value).some((character) => character.codePointAt(0)! < 32) ||
    /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value)
  )
    throw new Error('Filename is empty or contains unsupported filename characters.')
  if (/\.(wav|bwf)$/i.test(value))
    throw new Error('Enter Filename without .wav or .bwf; the extension is preserved.')
  if (/\.(L|R|C|LFE|Ls|Rs)$/i.test(value))
    throw new Error('Channel suffixes are preserved automatically; do not include one in Filename.')
}

export function filenameStem(name: string): string {
  return name.replace(/\.(wav|bwf)$/i, '')
}

export function metadataTargetNames(filename: string, members: string[], stem: string): string[] {
  if (stem !== filenameStem(filename)) validateFilenameStem(stem)
  return members.map((member) => {
    const name = member.replaceAll('\\', '/').split('/').pop()!
    const extension = name.match(/\.(wav|bwf)$/i)?.[0]
    if (!extension) throw new Error('Unsupported metadata file extension.')
    const suffix = members.length > 1 ? filenameStem(name).match(/\.(L|R|C|LFE|Ls|Rs)$/i)?.[0] : ''
    if (members.length > 1 && !suffix) throw new Error('Invalid split filename.')
    const target = stem + (suffix || '') + extension
    if (target !== name && new TextEncoder().encode(target).length > 255)
      throw new Error('Filename exceeds the filesystem limit (255 UTF-8 bytes).')
    return target
  })
}

export function validateBatchOperations(input: unknown): BatchOperation[] {
  if (!Array.isArray(input) || input.length > 100)
    throw new Error('Use at most 100 batch operations.')
  const result = input as BatchOperation[]
  for (const operation of result) {
    if (!operation || !BATCH_FIELDS.includes(operation.field))
      throw new Error('Choose a batch destination field.')
    switch (operation.kind) {
      case 'set':
      case 'text':
        if (typeof operation.value !== 'string' || operation.value.length > 16384)
          throw new Error('Batch text is too long or invalid.')
        if (operation.kind === 'text' && !['append', 'prepend'].includes(operation.mode))
          throw new Error('Choose Append or Prepend.')
        break
      case 'copy':
        if (
          !BATCH_FIELDS.includes(operation.from) ||
          !['copy', 'append', 'prepend'].includes(operation.mode)
        )
          throw new Error('Choose a source field and copy mode.')
        break
      case 'number':
        if (
          !Number.isSafeInteger(operation.start) ||
          operation.start < 0 ||
          !Number.isInteger(operation.width) ||
          operation.width < 1 ||
          operation.width > 4
        )
          throw new Error('Choose a nonnegative starting number and format 0, 00, 000 or 0000.')
        break
      case 'remove':
        if (
          !Number.isSafeInteger(operation.count) ||
          operation.count < 0 ||
          operation.count > 16384 ||
          !['beginning', 'end'].includes(operation.side)
        )
          throw new Error('Choose a character count and removal side.')
        break
      default:
        throw new Error('Unsupported batch operation.')
    }
  }
  return result
}

export function applyBatchOperations(
  original: BatchValues,
  operations: BatchOperation[],
  ordinal: number
): BatchValues {
  const values = { ...original }
  for (const operation of operations) {
    const field = operation.field
    if (operation.kind === 'set') values[field] = operation.value
    else if (operation.kind === 'text')
      values[field] =
        operation.mode === 'append'
          ? values[field] + operation.value
          : operation.value + values[field]
    else if (operation.kind === 'copy') {
      const source = values[operation.from]
      values[field] =
        operation.mode === 'copy'
          ? source
          : operation.mode === 'append'
            ? values[field] + source
            : source + values[field]
    } else if (operation.kind === 'number') {
      const value = operation.start + ordinal
      if (!Number.isSafeInteger(value) || value >= 10 ** operation.width)
        throw new Error(`Number ${value} exceeds format ${'0'.repeat(operation.width)}.`)
      values[field] += String(value).padStart(operation.width, '0')
    } else if (operation.count) {
      const characters = Array.from(segmenter.segment(values[field]), (part) => part.segment)
      values[field] =
        operation.side === 'beginning'
          ? characters.slice(operation.count).join('')
          : characters.slice(0, Math.max(0, characters.length - operation.count)).join('')
    }
    if (values[field].length > 16384) throw new Error(`${field} is too long.`)
  }
  const normalized = validateMetadataEdits(values, original)
  if (values.filename !== original.filename) validateFilenameStem(values.filename)
  return { ...normalized, filename: values.filename }
}

export interface BatchMetadataStatus {
  id: string
  phase: 'reading' | 'previewing' | 'ready' | 'saving' | 'stopped' | 'complete'
  total: number
  physical: number
  done: number
  changed: number
  errors: number
  saved: number
  message: string
}
export interface BatchMetadataRow {
  ordinal: number
  path: string
  filename: string
  before: BatchValues
  after: BatchValues
  changed: boolean
  error: string
  saved: boolean
  members?: { before: string; after: string }[]
}
export interface BatchMetadataSelection {
  ids: number[]
  sortBy?: string
  sortDir?: string
  shuffleSeed?: number
  preserveSelectionOrder?: boolean
}
export interface BatchMetadataPage {
  rows: BatchMetadataRow[]
  count: number
  status: BatchMetadataStatus
}
