import { expect, it } from 'vitest'
import {
  applyBatchOperations,
  filenameStem,
  metadataTargetNames,
  validateBatchOperations,
  type BatchValues,
  type BatchOperation
} from './batchMetadata'

const original: BatchValues = {
  description: 'Original',
  category: 'Ambience',
  library: 'Bank',
  source: 'SRC',
  filename: 'PREFIX_Wind'
}

it('replays the ordered operations from original values and preserves literal intermediate separators', () => {
  const operations: BatchOperation[] = [
    { kind: 'copy', field: 'description', from: 'filename', mode: 'copy' },
    { kind: 'remove', field: 'description', count: 7, side: 'beginning' },
    { kind: 'text', field: 'description', value: ' / ', mode: 'append' },
    { kind: 'copy', field: 'description', from: 'library', mode: 'append' }
  ]
  const result = applyBatchOperations(original, operations, 0)
  expect(result.description).toBe('Wind / Bank')
  expect(applyBatchOperations(original, operations, 0)).toEqual(result)
  expect(applyBatchOperations(original, [], 0)).toEqual(original)
  expect(original.description).toBe('Original')
})

it.each([1, 2, 3, 4])(
  'appends format width %i without adding a separator and rejects overflow',
  (width) => {
    const operations: BatchOperation[] = [{ kind: 'number', field: 'source', start: 0, width }]
    expect(applyBatchOperations(original, operations, 0).source).toBe('SRC' + '0'.repeat(width))
    expect(applyBatchOperations(original, operations, 1).source).toBe(
      'SRC' + '1'.padStart(width, '0')
    )
    expect(() => applyBatchOperations(original, operations, 10 ** width)).toThrow('exceeds format')
  }
)

it('copies from the current draft and removes human characters without splitting accents or emoji', () => {
  expect(
    applyBatchOperations(
      original,
      [
        { kind: 'set', field: 'library', value: 'New' },
        { kind: 'copy', from: 'library', field: 'description', mode: 'prepend' }
      ],
      0
    ).description
  ).toBe('NewOriginal')
  expect(
    applyBatchOperations(
      { ...original, description: 'e\u0301🔊Room' },
      [{ kind: 'remove', field: 'description', count: 2, side: 'beginning' }],
      0
    ).description
  ).toBe('Room')
  expect(
    applyBatchOperations(
      { ...original, description: 'Roome\u0301🔊' },
      [{ kind: 'remove', field: 'description', count: 2, side: 'end' }],
      0
    ).description
  ).toBe('Room')
  expect(
    applyBatchOperations(
      original,
      [{ kind: 'remove', field: 'description', count: 0, side: 'end' }],
      0
    )
  ).toEqual(original)
})

it('keeps extensions and split suffixes outside the editable filename', () => {
  expect(filenameStem('Sound.WAV')).toBe('Sound')
  expect(
    metadataTargetNames('Sound.wav', ['/Bank/Sound.L.wav', '/Bank/Sound.R.wav'], 'New001')
  ).toEqual(['New001.L.wav', 'New001.R.wav'])
  expect(() =>
    applyBatchOperations(original, [{ kind: 'set', field: 'filename', value: '../outside' }], 0)
  ).toThrow('Filename')
  expect(() =>
    applyBatchOperations(original, [{ kind: 'set', field: 'filename', value: 'New.wav' }], 0)
  ).toThrow('without')
})

it('validates final BWF limits and never accepts the excluded operations', () => {
  expect(() =>
    applyBatchOperations(
      original,
      [{ kind: 'set', field: 'description', value: 'é'.repeat(129) }],
      0
    )
  ).toThrow('256')
  for (const kind of ['folder', 'vowels', 'unsupported'])
    expect(() => validateBatchOperations([{ kind, field: 'description' }])).toThrow('Unsupported')
  expect(() =>
    validateBatchOperations([{ kind: 'number', field: 'source', start: -1, width: 3 }])
  ).toThrow('starting number')
})
