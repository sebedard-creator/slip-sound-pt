import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  countMatchingSounds,
  ftsQuery,
  insertSounds,
  openDatabase,
  searchSelectionPage,
  searchSounds,
  searchTablePage
} from './db'

let root: string
let db: ReturnType<typeof openDatabase>
type Entry = Parameters<typeof insertSounds>[1][number]
function entry(n: number, description: string, library = 'Fixture', source = 'Recorder'): Entry {
  return {
    path: join(root, `${n}.wav`),
    filename: `${String(n).padStart(6, '0')}.wav`,
    duration: n,
    channels: (n % 2) + 1,
    sample_rate: 48000,
    filesize: 100,
    category: 'Test',
    subcategory: null,
    confidence: 1,
    matched_terms: [],
    folder: '',
    metadata: {
      library,
      source,
      bwf: {
        description,
        originator: '',
        originatorReference: '',
        originationDate: '',
        originationTime: '',
        timeReference: '0',
        version: 0,
        codingHistory: ''
      }
    }
  }
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ss-boolean-search-'))
  db = openDatabase(root)
  const rows = [
    entry(1, 'Outdoor passby car'),
    entry(2, 'exterior passby truck'),
    entry(3, 'Extérieurs passby'),
    entry(4, 'ext passby'),
    entry(5, 'extra passby'),
    entry(6, 'outdoor idle'),
    entry(7, 'interior passby'),
    entry(8, 'quiet idle'),
    entry(9, 'fast pass by sports car'),
    entry(10, 'by pass'),
    entry(11, 'pass slow by'),
    entry(12, 'pass bystander'),
    entry(13, 'distant movement'),
    entry(14, 'passby', 'Outdoor'),
    { ...entry(15, 'passby'), category: 'Exterior' },
    entry(16, 'passby', 'Fixture', 'EXT'),
    { ...entry(17, ''), filename: 'Exterior_passbys.wav' },
    entry(18, 'or and not'),
    entry(19, 'air "horn" passby')
  ]
  insertSounds(db, rows)
})
afterEach(() => {
  db.close()
  rmSync(root, { recursive: true, force: true })
})
const found = (query: string): number[] =>
  searchSounds(db, { query, limit: 1000 })
    .map((row) => row.duration!)
    .sort((a, b) => a - b)

it('runs the exact Soundminer example as alternatives grouped before the required passby term', () => {
  const query = '(outdoor*, exterior, exterieur*, "ext") passby'
  expect(found(query)).toEqual([1, 2, 3, 4, 14, 15, 16, 17])
  expect(countMatchingSounds(db, { query })).toBe(8)
})

it('keeps bare prefix search and makes quotes exact indexed words', () => {
  expect(found('ext')).toEqual([2, 3, 4, 5, 15, 16, 17])
  expect(found('ext*')).toEqual(found('ext'))
  expect(found('"ext"')).toEqual([4, 16])
  expect(found('EXTÉRIEUR* passby')).toEqual([3])
  expect(found('passby')).toContain(17)
  expect(found('"passby"')).not.toContain(17)
})

it('matches quoted phrases in order and supports a prefix on the final phrase word', () => {
  expect(found('"pass by"')).toEqual([9])
  expect(found('“pass by”')).toEqual([9])
  expect(found('"pass by"*')).toEqual([9, 12])
  expect(found('"by pass"')).toEqual([10])
  expect(found('"air ""horn"""')).toEqual([19])
})

it('applies AND before OR and honors nested parentheses and comma alternatives', () => {
  expect(found('outdoor OR exterior passby')).toEqual([1, 2, 6, 14, 15, 17])
  expect(found('(outdoor OR exterior) passby')).toEqual([1, 2, 14, 15, 17])
  expect(found('((outdoor, exterior), exterieur*) AND passby')).toEqual([1, 2, 3, 14, 15, 17])
  expect(found('((outdoor or exterior) and passby)')).toEqual([1, 2, 14, 15, 17])
})

it('supports NOT exclusions after a positive term or group', () => {
  expect(found('(outdoor OR exterior) passby NOT truck')).toEqual([1, 14, 15, 17])
  expect(found('(outdoor OR exterior) passby AND NOT (car OR truck)')).toEqual([14, 15, 17])
  expect(found('"or" "and" "not"')).toEqual([18])
})

it.each([
  ['outdoor -car', [6, 14]],
  ['outdoor -car*', [6, 14]],
  ['outdoor-(car)', [6, 14]],
  ['outdoor-"car"', [6, 14]],
  ['outdoor AND -car', [6, 14]],
  ['outdoor -car -idle', [14]],
  ['(outdoor, exterior)-truck', [1, 6, 14, 15, 17]],
  ['(outdoor OR exterior) passby - (car, truck)', [14, 15, 17]],
  ['(outdoor -car) OR (exterior -truck)', [6, 14, 15, 17]],
  ['outdoor -(car -truck)', [6, 14]],
  ['by -"pass by"', [10, 11, 12]],
  ['by -"pass by"*', [10, 11]],
  ['by -(pass by)', []],
  ['"-outdoor" passby', [1, 14]]
] as [string, number[]][])('excludes words, prefixes, phrases and nested groups with minus: %s', (query, expected) => {
  expect(found(query)).toEqual(expected)
  expect(countMatchingSounds(db, { query })).toBe(expected.length)
})

it('applies chained negative groups to the room-tone search without excluding either word alone', () => {
  const descriptions = [
    'room tone small calm',
    'rt light wind',
    'roomtone quiet hum',
    'room tone soft buzz',
    'roomtone light hum',
    'rt light buzz',
    'rt light hum buzz',
    'room tone hum light',
    'roomtone light distant hum',
    'roomtone quiet muffled',
    'rt quiet muted',
    'roomtone small soft humming',
    'unrelated quiet light',
    'rt loud hum',
    'small light hum',
    'art light',
    'roomtone lightweight buzzing'
  ]
  insertSounds(db, descriptions.map((description, index) => entry(100 + index, description)))
  const positive = '("rt", room tone, roomtone) (small, light, little, quiet, muff*, muted, soft, silen*, short, petit, calm*)'
  const query = positive + ' -(light hum) -(light buzz)'
  const expected = [100, 101, 102, 103, 109, 110, 111]
  expect(found(positive)).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 116])
  expect(found(query)).toEqual(expected)
  expect(found(positive + ' NOT (light hum) NOT (light buzz)')).toEqual(expected)
  expect(countMatchingSounds(db, { query })).toBe(expected.length)
  expect(searchTablePage(db, { query, offset: 2, limit: 3 }).map(row => row.duration)).toEqual(expected.slice(2, 5))
  expect(searchSelectionPage(db, { query }).map(row => row.duration)).toEqual(expected)
})

it('preserves punctuation-separated words, unordered bare terms and punctuation-only no-search behavior', () => {
  expect(found('sports-car')).toEqual([9])
  expect(found('car sports')).toEqual([9])
  for (const query of ['', '---', '__ "']) {
    expect(ftsQuery(query)).toBeNull()
    expect(countMatchingSounds(db, { query })).toBe(19)
  }
})

it('keeps counts, sorted result pages, filters and cursor selection consistent for boolean matches', () => {
  insertSounds(
    db,
    Array.from({ length: 2105 }, (_, i) => entry(1000 + i, `${i % 2 ? 'water' : 'wind'} pass by`))
  )
  const params = {
    query: '(water*, wind*) "pass by"',
    channels: 2,
    sortBy: 'filename' as const,
    sortDir: 'desc' as const
  }
  const total = countMatchingSounds(db, params)
  expect(total).toBe(1052)
  const first = searchTablePage(db, { ...params, offset: 0, limit: 100 })
  const second = searchTablePage(db, { ...params, offset: 100, limit: 100 })
  expect(new Set([...first, ...second].map((row) => row.id)).size).toBe(200)
  expect(first[0].filename > second[0].filename).toBe(true)
  const selected = searchSelectionPage(db, params)
  const rest = searchSelectionPage(db, params, selected.at(-1)!.id)
  expect(selected.length + rest.length).toBe(total)
  expect(new Set([...selected, ...rest].map((row) => row.id)).size).toBe(total)
})

it.each([
  ['(outdoor, exterior', 'Close the search group'],
  ['"pass by', 'Close the quoted'],
  ['outdoor OR', 'Add a search word'],
  ['outdoor,,passby', 'Add a search word'],
  ['NOT outdoor', 'before NOT'],
  ['outdoor AND NOT', 'Add a search word'],
  ['outdoor -', 'Add a search word'],
  ['outdoor -()', 'inside the parentheses'],
  ['outdoor -(car', 'Close the search group'],
  ['-outdoor', 'before NOT'],
  ['outdoor --car', 'before NOT'],
  ['() outdoor', 'inside the parentheses'],
  ['out*door', 'Use * only'],
  ['*outdoor', 'Use * only'],
  ['outdoor)', 'Unexpected right parenthesis']
])('rejects incomplete/unsupported syntax before issuing an FTS query: %s', (query, message) => {
  for (const search of [searchSounds, searchTablePage, countMatchingSounds, searchSelectionPage])
    expect(() => search(db, { query })).toThrow(message)
})

it('bounds query length, word count and nesting without accepting native FTS or SQL directives', () => {
  expect(() => ftsQuery('w'.repeat(4097))).toThrow('too long')
  expect(() => ftsQuery(Array(129).fill('wind').join(' '))).toThrow('too many words')
  expect(() => ftsQuery('('.repeat(17) + 'wind' + ')'.repeat(17))).toThrow('nested too deeply')
  expect(() => found('wind; DROP TABLE sounds --')).toThrow('before NOT')
  expect(found('filename:outdoor')).toEqual([])
  expect(found('NEAR(outdoor)')).toEqual([])
  expect(countMatchingSounds(db, { query: '' })).toBe(19)
})
