type Token = { kind: 'term'; match: string } | { kind: 'and' | 'or' | 'not' | 'open' | 'close' }

// Compile only our documented syntax. User text never becomes raw FTS operators
// or SQL, and SQLite's existing index performs the actual boolean matching.
export function ftsQuery(raw: string | undefined): string | null {
  if (!raw) return null
  if (raw.length > 4096) throw new Error('Search is too long (maximum 4096 characters).')
  const text = raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[“”]/g, '"')
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  const tokens: Token[] = []
  let words = 0
  function term(value: string, quoted: boolean, prefix: boolean): void {
    const parts = value.match(/[\p{L}\p{N}]+/gu) ?? []
    words += parts.length
    if (words > 128) throw new Error('Search has too many words (maximum 128).')
    if (!parts.length) return
    const match = quoted
      ? `"${parts.join(' ')}"${prefix ? '*' : ''}`
      : parts.map((part) => `"${part}"*`).join(' AND ')
    tokens.push({ kind: 'term', match: !quoted && parts.length > 1 ? `(${match})` : match })
  }

  for (let position = 0; position < text.length;) {
    const character = text[position]
    if (/\s/u.test(character)) {
      position++
      continue
    }
    // A minus at a token boundary is the same exclusion as NOT. Hyphens
    // inside a bare word (sports-car) remain searchable word separators.
    if (character === '-') {
      tokens.push({ kind: 'not' })
      position++
      continue
    }
    if ('(),'.includes(character)) {
      tokens.push({ kind: character === '(' ? 'open' : character === ')' ? 'close' : 'or' })
      position++
      continue
    }
    if (character === '"') {
      position++
      let value = '',
        closed = false
      while (position < text.length) {
        if (text[position] === '"') {
          if (text[position + 1] === '"') {
            value += '"'
            position += 2
            continue
          }
          position++
          closed = true
          break
        }
        value += text[position++]
      }
      if (!closed) throw new Error('Close the quoted word or phrase with a double quote (").')
      const prefix = text[position] === '*'
      if (prefix) position++
      term(value, true, prefix)
      continue
    }
    const start = position
    while (position < text.length && !/[\s(),"]/u.test(text[position])) {
      // Parenthesized/quoted exclusions also work without a separating space.
      if (text[position] === '-' && ['(', '"'].includes(text[position + 1])) break
      position++
    }
    const value = text.slice(start, position)
    if (value === 'and' || value === 'or' || value === 'not') {
      tokens.push({ kind: value })
      continue
    }
    if (value.includes('*') && !/^[^*]+\*$/.test(value))
      throw new Error('Use * only at the end of a word, for example outdoor*.')
    term(value, false, false)
  }
  if (!tokens.length) return null

  let position = 0,
    depth = 0
  const kind = (): Token['kind'] | undefined => tokens[position]?.kind
  function primary(): string {
    const token = tokens[position++]
    if (!token) throw new Error('Add a search word after the operator.')
    if (token.kind === 'term') return token.match
    if (token.kind === 'open') {
      if (++depth > 16) throw new Error('Search groups are nested too deeply (maximum 16).')
      if (kind() === 'close') throw new Error('Add a search word inside the parentheses.')
      const match = alternatives()
      if (kind() !== 'close') throw new Error('Close the search group with a right parenthesis ).')
      position++
      depth--
      return match
    }
    if (token.kind === 'close') throw new Error('Unexpected right parenthesis ).')
    throw new Error(`Add a search word before ${token.kind.toUpperCase()}.`)
  }
  function exclusions(): string {
    let match = primary()
    while (kind() === 'not' || (kind() === 'and' && tokens[position + 1]?.kind === 'not')) {
      if (kind() === 'and') position++
      position++
      match = `(${match} NOT ${primary()})`
    }
    return match
  }
  function conjunction(): string {
    const matches = [exclusions()]
    while (kind() === 'and' || kind() === 'term' || kind() === 'open') {
      if (kind() === 'and') position++
      matches.push(exclusions())
    }
    return matches.length > 1 ? `(${matches.join(' AND ')})` : matches[0]
  }
  function alternatives(): string {
    const matches = [conjunction()]
    while (kind() === 'or') {
      position++
      matches.push(conjunction())
    }
    return matches.length > 1 ? `(${matches.join(' OR ')})` : matches[0]
  }

  // Every word must match the start of a word in the name, category or folder, in
  // any order: "door squeak" finds "Squeaky_Door_02.wav". Null when there's nothing
  // searchable, e.g. only punctuation.
  // Bare searches retain this behavior; quotes and explicit operators override it.
  const match = alternatives()
  if (position !== tokens.length) throw new Error('Unexpected right parenthesis ).')
  return match
}
