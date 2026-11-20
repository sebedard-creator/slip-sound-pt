// Path ranges used by indexed folder searches.

export const separatorOf = (p: string): '/' | '\\' =>
  p.includes('\\') && !p.includes('/') ? '\\' : '/'

const trimSep = (p: string, sep: string): string =>
  p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p

// Half-open string range [lo, hi) that holds every path inside `folder`.
// The character after the separator in code-point order closes the range, so a
// plain indexed `path >= lo AND path < hi` matches the folder and its subfolders
// but not a sibling like "Foley2" when filtering "Foley".
export function folderRange(folder: string, sep = separatorOf(folder)): [string, string] {
  const base = trimSep(folder, sep)
  const prefix = base.endsWith(sep) ? base : base + sep
  return [prefix, prefix.slice(0, -1) + String.fromCharCode(sep.charCodeAt(0) + 1)]
}
