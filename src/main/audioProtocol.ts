import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { Readable } from 'node:stream'

const AUDIO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.bwf': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.m4a': 'audio/mp4'
}

// Serves a local audio file with proper HTTP Range support. The <audio>
// element issues `Range: bytes=N-` requests whenever it seeks (click-to-seek,
// region looping). Proxying to net.fetch(file://) ignores the Range header and
// returns the whole file from byte 0, so the media pipeline decodes header /
// misaligned PCM bytes as if they started at offset N — heard as a burst of
// extremely loud static.
export async function serveAudioFile(filePath: string, requestHeaders: Headers, rendererOrigin: string): Promise<Response> {
  const rangeHeader = requestHeaders.get('range')
  let size: number
  try {
    const st = await stat(filePath)
    if (!st.isFile()) return new Response(null, { status: 404 })
    size = st.size
  } catch {
    return new Response(null, { status: 404 })
  }

  const headers: Record<string, string> = {
    'Content-Type': AUDIO_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes'
  }
  if (requestHeaders.get('origin') === rendererOrigin) {
    headers['Access-Control-Allow-Origin'] = rendererOrigin
    headers['Vary'] = 'Origin'
  }

  const toBody = (start: number, end: number): ReadableStream =>
    Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream

  const match = rangeHeader ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null
  if (!match || (match[1] === '' && match[2] === '')) {
    headers['Content-Length'] = String(size)
    return new Response(size > 0 ? toBody(0, size - 1) : null, { status: 200, headers })
  }

  let start: number
  let end: number
  if (match[1] === '') {
    // Suffix range: last N bytes
    start = Math.max(0, size - parseInt(match[2], 10))
    end = size - 1
  } else {
    start = parseInt(match[1], 10)
    end = match[2] === '' ? size - 1 : Math.min(parseInt(match[2], 10), size - 1)
  }

  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
  }

  headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  headers['Content-Length'] = String(end - start + 1)
  return new Response(toBody(start, end), { status: 206, headers })
}
