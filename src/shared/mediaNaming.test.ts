import { describe, expect, it } from 'vitest'
import { mediaFilename, mediaNameFields } from './mediaNaming'
import { editableMetadata } from './metadataEditing'
import { mediaDescription } from './catalog'

const id = '123456abcdef'

describe('generated media filenames', () => {
  it('shares the canonical Description with editing and naming, including intentional clears and old catalogs', () => {
    const bwf = { description: 'Physical BWF text' }
    for (const metadata of [{ description: 'Soundminer text', bwf }, { description: '', bwf }, { bwf }]) {
      const expected = metadata.description ?? bwf.description
      expect(mediaDescription(metadata)).toBe(expected)
      expect(editableMetadata(metadata).description).toBe(expected)
      expect(mediaNameFields({ filename: 'original.wav', metadata }).description).toBe(expected)
    }
  })

  it('displays embedded fields in the requested order, followed by a fixed-width unique ID', () => {
    const fields = mediaNameFields({
      filename: 'old.wav',
      category: 'Water',
      subcategory: 'River',
      metadata: { bwf: { description: 'Quiet stream' }, library: 'Nature', source: 'Recorder A' }
    })
    expect(mediaFilename(fields, id)).toBe(
      'Quiet stream_Water _ River_Nature_Recorder A_123456abcdef.wav'
    )
  })

  it('allocates Source, Description, Library, then Category within the complete 150-character budget', () => {
    const fields = {
      source: 'S'.repeat(40),
      description: 'D'.repeat(40),
      library: 'L'.repeat(40),
      category: 'C'.repeat(40)
    }
    const filename = mediaFilename(fields, id)
    expect(filename).toBe(
      `${'D'.repeat(40)}_${'C'.repeat(10)}_${'L'.repeat(40)}_${'S'.repeat(40)}_${id}.wav`
    )
    expect(Array.from(filename)).toHaveLength(150)
    const effected = mediaFilename(fields, id, 'wav', '__vs0.01__mono', '_CH08')
    expect(Array.from(effected)).toHaveLength(150)
    expect(effected).toContain('D'.repeat(40))
    expect(effected).toContain('S'.repeat(40))
    expect(effected.split('__vs')[0]).not.toContain('C')
    expect(effected).toMatch(/__vs0\.01__mono_123456abcdef_CH08\.wav$/)
  })

  it('preserves Source ahead of every other field when that field consumes the budget', () => {
    const filename = mediaFilename(
      { source: 'S'.repeat(200), description: 'D', library: 'L', category: 'C' },
      id
    )
    expect(filename).toMatch(/^S+_123456abcdef\.wav$/)
    expect(Array.from(filename).length).toBeLessThanOrEqual(150)
  })

  it('also respects the decomposed macOS filesystem byte limit with accents and Unicode', () => {
    const filename = mediaFilename(
      { source: 'é音🎧'.repeat(100), description: 'Description' },
      id,
      'wav',
      '',
      '.R'
    )
    expect(Buffer.byteLength(filename.normalize('NFD'))).toBeLessThanOrEqual(255)
    expect(Array.from(filename).length).toBeLessThanOrEqual(150)
    expect(filename).not.toContain('\ufffd')
    expect(filename).toMatch(/_123456abcdef\.R\.wav$/)
  })

  it('falls back to the original stem when metadata is absent and sanitizes every field', () => {
    expect(
      mediaFilename(mediaNameFields({ filename: 'Original.wav', category: 'Uncategorized' }), id)
    ).toBe('Original_123456abcdef.wav')
    expect(mediaFilename({ description: '../a/b\\c:?\n', source: 'source. ' }, id, 'ogg')).toBe(
      '_a_b_c____source_123456abcdef.ogg'
    )
    expect(mediaFilename({ fallback: '...' }, id)).toBe('audio_123456abcdef.wav')
    expect(() => mediaFilename({}, '../bad')).toThrow('suffix')
    expect(() => mediaFilename({}, id, 'wav', '/escape')).toThrow('suffix')
  })
})
