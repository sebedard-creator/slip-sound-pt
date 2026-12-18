import { mediaDescription, type MediaMetadata } from './catalog'

export const MAX_MEDIA_FILENAME_CHARACTERS = 150
const MAX_FILENAME_BYTES = 255
const ASCII_LETTERS: Record<string, string> = {
  Æ: 'AE', æ: 'ae', Œ: 'OE', œ: 'oe', Ø: 'O', ø: 'o', Ł: 'L', ł: 'l',
  ß: 'ss', ẞ: 'SS', Đ: 'D', đ: 'd', Ð: 'D', ð: 'd', Þ: 'Th', þ: 'th'
}
export interface MediaNameFields {
  description?: string
  category?: string
  library?: string
  source?: string
  fallback?: string
}

export function mediaNameFields(row: {
  filename: string
  category?: string | null
  subcategory?: string | null
  metadata?: Pick<MediaMetadata, 'description' | 'library' | 'source' | 'category'> & {
    bwf?: { description: string }
  }
}): MediaNameFields {
  const category =
    row.category && row.category !== 'Uncategorized' ? row.category : row.metadata?.category
  return {
    description: mediaDescription(row.metadata),
    category: category ? category + (row.subcategory ? ' / ' + row.subcategory : '') : undefined,
    library: row.metadata?.library,
    source: row.metadata?.source,
    fallback: row.filename.replace(/\.[^.]+$/, '')
  }
}

function clean(value: unknown, asciiOnly: boolean): string {
  if (typeof value !== 'string') return ''
  let text = value.normalize(asciiOnly ? 'NFKD' : 'NFC')
  if (asciiOnly) {
    text = text.replace(/\p{M}/gu, '')
      .replace(/[ÆæŒœØøŁłßẞĐđÐðÞþ]/g, character => ASCII_LETTERS[character])
      .replace(/[^A-Za-z0-9 _-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[ _]+|[ _]+$/g, '')
  }
  return text
    // eslint-disable-next-line no-control-regex -- filenames cannot contain control characters or path separators
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
}

function bytes(value: string): number {
  return new TextEncoder().encode(value.normalize('NFD')).length
}
function prefix(value: string, characters: number, byteLimit: number): string {
  let output = '',
    used = 0
  for (const character of value) {
    const size = bytes(character)
    if (characters <= 0 || used + size > byteLimit) break
    output += character
    characters--
    used += size
  }
  return output.replace(/[. ]+$/, '')
}

// Allocation order differs intentionally from display order. Every suffix and the extension consumes the same budget.
export function mediaFilename(
  fields: MediaNameFields,
  id: string,
  extension: 'wav' | 'ogg' = 'wav',
  effects = '',
  channel = '',
  asciiOnly = false
): string {
  if (
    !/^[a-f0-9]{12}$/i.test(id) ||
    !/^(?:__(?:vs|tce)[0-9.]+)?(?:__mono)?(?:__phat)?(?:__verb-(?:small|med|long))?$/.test(effects) ||
    !/^(?:\.[LR]|_CH\d{2})?$/.test(channel)
  )
    throw new Error('Invalid media filename suffix')
  const suffix = `${effects}_${id}${channel}.${extension}`
  if (
    !['wav', 'ogg'].includes(extension) ||
    suffix.length >= MAX_MEDIA_FILENAME_CHARACTERS ||
    bytes(suffix) >= MAX_FILENAME_BYTES
  ) {
    throw new Error('Media filename suffix exceeds its budget')
  }
  const values = {
    description: clean(fields.description, asciiOnly),
    category: clean(fields.category, asciiOnly),
    library: clean(fields.library, asciiOnly),
    source: clean(fields.source, asciiOnly)
  }
  if (!Object.values(values).some(Boolean)) {
    return (
      prefix(
        clean(fields.fallback, asciiOnly) || 'audio',
        MAX_MEDIA_FILENAME_CHARACTERS - suffix.length,
        MAX_FILENAME_BYTES - bytes(suffix)
      ) + suffix
    )
  }
  let characters = MAX_MEDIA_FILENAME_CHARACTERS - suffix.length
  let byteLimit = MAX_FILENAME_BYTES - bytes(suffix)
  let count = 0
  for (const key of ['source', 'description', 'library', 'category'] as const) {
    const separator = count > 0 ? 1 : 0
    values[key] = prefix(values[key], characters - separator, byteLimit - separator)
    if (values[key]) {
      characters -= Array.from(values[key]).length + separator
      byteLimit -= bytes(values[key]) + separator
      count++
    }
  }
  return (
    [values.description, values.category, values.library, values.source].filter(Boolean).join('_') +
    suffix
  )
}
