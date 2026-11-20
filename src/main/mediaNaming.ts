import { splitAudioSource } from './audioSource'
import { basename } from 'node:path'
import { stat } from 'node:fs/promises'
import { readCatalogMedia } from './mediaMetadata'
import { mediaNameFields, type MediaNameFields } from '../shared/mediaNaming'

export async function readMediaNameFields(
  path: string,
  inherited?: MediaNameFields
): Promise<MediaNameFields> {
  if (inherited) return inherited
  const info = await stat(path)
  const { metadata } = await readCatalogMedia(path, info.size)
  return mediaNameFields({
    filename: (await splitAudioSource(path))?.filename ?? basename(path),
    category: metadata.category,
    subcategory: metadata.subcategory,
    metadata
  })
}
