export const MAX_CLAP_TEXT_LENGTH = 512

export function clapTextQuery(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Enter a sound description.')
  const text = value.trim().normalize('NFC')
  if (!text || text.length > MAX_CLAP_TEXT_LENGTH || /[\u0000-\u001f\u007f]/u.test(text) || !/[\p{L}\p{N}]/u.test(text))
    throw new Error(`Enter a sound description of 1–${MAX_CLAP_TEXT_LENGTH} characters.`)
  return text
}
