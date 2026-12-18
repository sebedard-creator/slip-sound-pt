import { describe, expect, it } from 'vitest'
import { mediaFilename, mediaNameFields } from './mediaNaming'
import { editableMetadata } from './metadataEditing'
import { mediaDescription } from './catalog'

const id = '123456abcdef'

describe('generated media filenames', () => {
  it('reserves the full TCE suffix, UID and split-channel extension within 150 characters', () => {
    const name = mediaFilename({ description: 'x'.repeat(200) }, id, 'wav', '__tce0.1__mono', '.R')
    expect(name).toHaveLength(150)
    expect(name.endsWith(`__tce0.1__mono_${id}.R.wav`)).toBe(true)
  })
  it('optionally transliterates accents and ligatures and excludes punctuation from every naming field', () => {
    const fields = { description: 'Porte éèïà @#(@*@)%%*#)*??))(!@*$)\\*?', category: 'Foley!?',
      library: 'Québec', source: 'Réc01' }
    expect(mediaFilename(fields, id, 'wav', '', '', true)).toBe(`Porte eeia_Foley_Quebec_Rec01_${id}.wav`)
    expect(mediaFilename({ fallback: 'Ææ Œœ Øø Łł ßẞ Đđ Ðð Þþ' }, id, 'wav', '', '', true))
      .toBe(`AEae OEoe Oo Ll ssSS Dd Dd Thth_${id}.wav`)
    expect(mediaFilename({ fallback: 'e\u0301te\u0301.wav' }, id, 'wav', '', '', true)).toBe(`ete_wav_${id}.wav`)
    expect(mediaFilename(fields, id)).toContain('éèïà @#(')
    expect(fields.library).toBe('Québec')
  })

  it('applies ASCII cleanup before allocating names, retains channel suffixes and handles symbol-only names', () => {
    const fields = { description: 'é@🎧'.repeat(150), category: 'C'.repeat(40), library: 'L'.repeat(40),
      source: 'S'.repeat(40) }
    const name = mediaFilename(fields, id, 'wav', '__vs0.01__mono', '_CH08', true)
    expect(name).toMatch(/^[A-Za-z0-9 _.-]+$/)
    expect(name).toHaveLength(150)
    expect(name).toContain('S'.repeat(40))
    expect(name).toMatch(/__vs0\.01__mono_123456abcdef_CH08\.wav$/)
    expect(mediaFilename({ fallback: '@#(@*@)%%*#)*??))(!@*$)\\*?' }, id, 'wav', '', '.R', true))
      .toBe(`audio_${id}.R.wav`)
  })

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
