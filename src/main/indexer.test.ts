import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { getSoundStates, openDatabase, restoreSoundStates, searchSounds, setCategory } from './db'
import { reindexFolder } from './indexer'

const folders: string[] = []

function libraryWithKick(): string {
  const folder = mkdtempSync(join(tmpdir(), 'slip-sound-indexer-'))
  folders.push(folder)
  writeFileSync(join(folder, 'kick.wav'), Buffer.alloc(44))
  return folder
}

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('metadata-only categorization', () => {
  it('restores category edits in a newly created catalog', async () => {
    const folder = libraryWithKick()
    const db = openDatabase(folder)
    try {
      await reindexFolder(db, folder)
      const [row] = searchSounds(db, { query: '' })
      const before = getSoundStates(db, [row.path])
      setCategory(db, row.path, 'Manual category', 'Manual leaf')
      expect(searchSounds(db, { query: '' })[0].category_manual).toBe(true)
      restoreSoundStates(db, before)
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        id: row.id, category: 'Uncategorized', subcategory: null, category_manual: false
      })
    } finally {
      db.close()
    }
  })

  it('does not infer a category from a filename', async () => {
    const folder = libraryWithKick()
    const db = openDatabase(folder)

    try {
      await reindexFolder(db, folder)
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        category: 'Uncategorized', subcategory: null, confidence: 0, matched_terms: []
      })
    } finally {
      db.close()
    }
  })

  it('removes cached guesses and their search entries before a legacy catalog is displayed', async () => {
    const folder = libraryWithKick()
    let db = openDatabase(folder)
    await reindexFolder(db, folder)
    db.exec(`UPDATE sounds SET category = 'Legacyguess', subcategory = 'Guessedleaf',
      confidence = 0.9, matched_terms = '["kick"]', catalog_version = 5`)
    expect(searchSounds(db, { query: 'Legacyguess' })).toHaveLength(1)
    db.close()
    db = openDatabase(folder)
    try {
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        category: 'Uncategorized', subcategory: null, confidence: 0, matched_terms: []
      })
      expect(searchSounds(db, { query: 'Legacyguess' })).toHaveLength(0)
      await reindexFolder(db, folder)
      expect(searchSounds(db, { query: '' })[0].category).toBe('Uncategorized')
    } finally {
      db.close()
    }
  })

  it('preserves manual category assignments and identity through the upgrade', async () => {
    const folder = libraryWithKick()
    let db = openDatabase(folder)
    await reindexFolder(db, folder)
    const [before] = searchSounds(db, { query: '' })
    setCategory(db, before.path, 'Manual category', 'Manual leaf')
    db.exec('UPDATE sounds SET catalog_version = 5')
    db.close()
    db = openDatabase(folder)
    try {
      await reindexFolder(db, folder)
      expect(searchSounds(db, { query: '' })[0]).toMatchObject({
        id: before.id, category: 'Manual category', subcategory: 'Manual leaf', category_manual: true
      })
    } finally {
      db.close()
    }
  })
})
