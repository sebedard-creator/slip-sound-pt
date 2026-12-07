import { mediaDescription, type MediaMetadata } from './catalog'

export const METADATA_FIELDS = ['description', 'category', 'library', 'source'] as const
export type MetadataField = (typeof METADATA_FIELDS)[number]
export type EditableMetadata = Record<MetadataField, string>
export interface MetadataSnapshot {
  path: string
  version: string
  files: number
  filename: string
  members: string[]
  fields: EditableMetadata
}
export interface MetadataSaveRequest {
  path: string
  version: string
  fields: EditableMetadata
  filenameStem?: string
}

export function editableMetadata(
  metadata: Pick<MediaMetadata, 'description' | 'category' | 'subcategory' | 'library' | 'source'> & {
    bwf?: Pick<NonNullable<MediaMetadata['bwf']>, 'description'>
  }
): EditableMetadata {
  return {
    description: mediaDescription(metadata),
    category: [metadata.category, metadata.subcategory].filter(Boolean).join(' / '),
    library: metadata.library ?? '',
    source: metadata.source ?? ''
  }
}

export function validateMetadataEdits(
  input: unknown,
  baseline?: EditableMetadata
): EditableMetadata {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Enter the four metadata fields.')
  const result = {} as EditableMetadata
  for (const field of METADATA_FIELDS) {
    const value = (input as Record<string, unknown>)[field]
    if (typeof value !== 'string') throw new Error(`Invalid ${field}.`)
    if (value.length > 16384) throw new Error(`${field} is too long.`)
    const text = value.trim()
    const bytes = new TextEncoder().encode(text)
    if (
      Array.from(text).some((character) => {
        const code = character.codePointAt(0)!
        return (code < 32 && ![9, 10, 13].includes(code)) || code === 0xfffe || code === 0xffff
      }) ||
      new TextDecoder().decode(bytes) !== text
    )
      throw new Error(`${field} contains unsupported text characters.`)
    const maximum = field === 'description' ? 256 : 4096
    if (bytes.length > maximum && text !== baseline?.[field])
      throw new Error(`${field} is too long (maximum ${maximum} UTF-8 bytes).`)
    result[field] = text
  }
  return result
}
