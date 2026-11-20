import { describe, expect, it } from 'vitest'
import { folderRange } from './folders'

describe('folderRange', () => {
  const inRange = (p: string, [lo, hi]: [string, string]): boolean => p >= lo && p < hi

  it('covers the folder and its subfolders but not siblings with the same prefix', () => {
    const r = folderRange('/lib/Foley')
    expect(inRange('/lib/Foley/step.wav', r)).toBe(true)
    expect(inRange('/lib/Foley/Cloth/zip.wav', r)).toBe(true)
    expect(inRange('/lib/Foley2/odd.wav', r)).toBe(false)
    expect(inRange('/lib/Foley', r)).toBe(false)
  })

  it('ignores a trailing separator and handles Windows paths', () => {
    expect(folderRange('/lib/Foley/')).toEqual(folderRange('/lib/Foley'))
    const r = folderRange('C:\\lib\\Foley')
    expect(inRange('C:\\lib\\Foley\\a.wav', r)).toBe(true)
    expect(inRange('C:\\lib\\Foley2\\a.wav', r)).toBe(false)
  })
})
