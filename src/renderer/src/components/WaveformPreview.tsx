import { createEffect, createMemo, createSignal, onCleanup, onMount, Show, untrack } from 'solid-js'
import type { SoundRow } from '../../../preload/index'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { showToast } from './ui/Toast'
import { formatTime, readCanvasTheme, waveformDisplayScale } from '../waveformDraw'
import { MAX_WAVEFORM_CHANNELS, type WaveformPeaks } from '../../../shared/waveform'
import { PreviewPlayer } from '../previewPlayer'
import { MIN_VARISPEED, MAX_VARISPEED, validateVarispeed, varispeedLabel } from '../../../shared/varispeed'
import { formatRegionClipboard } from '../../../shared/regionTime'
import { clipGainLabel } from '../../../shared/clipGain'
import { decodeSpectrogram } from '../../../shared/spectral'
import { spectralLayer, type SpectralLayer } from '../spectralDraw'
import { ClipboardCopy, Gauge } from 'lucide-solid'
import { EarProtectionIcon } from './AudioControlIcons'
import { PlayIcon, PauseIcon, Volume2Icon, VolumeXIcon, XIcon, RefreshCwIcon } from './icons'

export interface WaveformApi {
  togglePlay: () => void
  play: () => void
  pause: () => void
  hasRegion?: () => boolean
  reload?: () => void
  prepareAndSpot?: () => void
  clearRegion?: () => void
  addSyncPoint?: () => void
}

const DRAG_THRESHOLD_PX = 4
// Shortest selection treated as a playable/loopable region, in seconds.
const MIN_REGION_SEC = 0.03
const WAVEFORM_HEIGHT_KEY = 'slipsound:waveform-height'
const MIN_WAVEFORM_HEIGHT = 80
const MIN_LIBRARY_HEIGHT = 160
const MAX_PREVIEW_VOLUME = 2

function savedWaveformHeight(): number | null {
  try {
    const value = Number(localStorage.getItem(WAVEFORM_HEIGHT_KEY))
    if (Number.isFinite(value) && value >= MIN_WAVEFORM_HEIGHT && value <= 10000) return value
  } catch {
    // The preview remains resizable when local preferences are unavailable.
  }
  return null
}

export default function WaveformPreview(props: {
  row: SoundRow | null
  autoPlay: boolean
  loopPlayback: boolean
  earProtection: boolean
  onToggleEarProtection: () => void
  varispeed: number
  sumToMono: boolean
  onVarispeedChange: (rate: number) => void
  resizeSpace: HTMLElement | undefined
  selectedCount?: number
  onApi?: (api: WaveformApi) => void
  onPlaybackStarted?: (path: string) => void
  onDirectSpot?: (region: { start: number; end: number } | null) => void
  onSyncPointChange?: (path: string, seconds: number | null) => Promise<void>
  syncPointBusy?: boolean
  directSpotBusy?: boolean
  clipGainDb?: number
  spectral?: boolean
}) {
  let canvas: HTMLCanvasElement | undefined
  let canvasWrap: HTMLDivElement | undefined
  const player = new PreviewPlayer({
    loaded: onAudioLoaded,
    play: onAudioPlay,
    pause: onAudioPause,
    ended: onAudioEnded,
    error: reportPlaybackError,
    buffering: (loading) => setAudioLoading(loading)
  })
  let dock: HTMLDivElement | undefined

  const [waveform, setWaveform] = createSignal<WaveformPeaks | null>(null)
  const [waveformDetail, setWaveformDetail] = createSignal<WaveformPeaks | null>(null)
  const [spectralOverview, setSpectralOverview] = createSignal<SpectralLayer>()
  const [spectralDetail, setSpectralDetail] = createSignal<SpectralLayer>()
  const [spectralLoading, setSpectralLoading] = createSignal(false)
  const [spectralError, setSpectralError] = createSignal('')
  const [spectralRevision, setSpectralRevision] = createSignal(0)
  let spectralPath = ''
  const spectralSource = createMemo(() => props.row?.path ?? '')
  const displayScale = createMemo(() => waveformDisplayScale(waveform()?.channels ?? []))
  const [displayGainDb, setDisplayGainDb] = createSignal(0)
  const displayGain = createMemo(() => 10 ** (displayGainDb() / 20))
  const channelCount = (): number =>
    waveform()?.channels.length ??
    Math.max(1, Math.min(MAX_WAVEFORM_CHANNELS, props.row?.channels ?? 1))
  const [preferredHeight, setPreferredHeight] = createSignal<number | null>(savedWaveformHeight())
  const [maximumHeight, setMaximumHeight] = createSignal(
    Math.max(MIN_WAVEFORM_HEIGHT, window.innerHeight)
  )
  const previewHeight = (): number =>
    Math.min(
      maximumHeight(),
      preferredHeight() ?? Math.max(180, Math.min(channelCount() * 44, window.innerHeight * 0.45))
    )
  let heightDrag:
    | {
        pointerId: number
        startY: number
        height: number
        previous: number | null
        handle: HTMLDivElement
        cursor: string
        userSelect: string
      }
    | undefined

  function updateHeightLimit(): void {
    const parent = dock?.parentElement
    if (!parent?.clientHeight || !dock || !canvasWrap) return
    let occupied = 0
    for (const sibling of Array.from(parent.children)) {
      if (sibling === dock || sibling === props.resizeSpace) continue
      const style = getComputedStyle(sibling)
      if (style.display === 'none' || style.position === 'fixed' || style.position === 'absolute') continue
      occupied +=
        sibling.getBoundingClientRect().height +
        (parseFloat(style.marginTop) || 0) +
        (parseFloat(style.marginBottom) || 0)
    }
    const controls = dock.getBoundingClientRect().height - canvasWrap.getBoundingClientRect().height
    setMaximumHeight(
      Math.max(
        MIN_WAVEFORM_HEIGHT,
        Math.floor(parent.clientHeight - occupied - controls - MIN_LIBRARY_HEIGHT)
      )
    )
  }

  function setPreviewHeight(height: number): void {
    setPreferredHeight(Math.max(MIN_WAVEFORM_HEIGHT, Math.min(maximumHeight(), Math.round(height))))
  }

  function saveHeight(): void {
    try {
      localStorage.setItem(WAVEFORM_HEIGHT_KEY, String(previewHeight()))
    } catch {
      // Keep the current height even if it cannot be saved.
    }
  }

  function startHeightResize(event: PointerEvent): void {
    if (event.button !== 0 || heightDrag || !canvasWrap) return
    event.preventDefault()
    event.stopPropagation()
    const handle = event.currentTarget as HTMLDivElement
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    updateHeightLimit()
    heightDrag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      height: canvasWrap.getBoundingClientRect().height,
      previous: preferredHeight(),
      handle,
      cursor: document.body.style.cursor,
      userSelect: document.body.style.userSelect
    }
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }

  function moveHeightResize(event: PointerEvent): void {
    if (heightDrag?.pointerId !== event.pointerId) return
    setPreviewHeight(heightDrag.height + heightDrag.startY - event.clientY)
  }

  function finishHeightResize(cancel = false, pointerId?: number): void {
    if (!heightDrag || (pointerId !== undefined && heightDrag.pointerId !== pointerId)) return
    const previous = heightDrag
    heightDrag = undefined
    if (cancel) setPreferredHeight(previous.previous)
    else saveHeight()
    document.body.style.cursor = previous.cursor
    document.body.style.userSelect = previous.userSelect
    if (previous.handle.hasPointerCapture(previous.pointerId))
      previous.handle.releasePointerCapture(previous.pointerId)
  }

  function onResizeKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && heightDrag) {
      event.preventDefault()
      event.stopPropagation()
      finishHeightResize(true)
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    updateHeightLimit()
    const step = event.shiftKey ? 32 : 8
    setPreviewHeight(
      event.key === 'Home'
        ? MIN_WAVEFORM_HEIGHT
        : event.key === 'End'
          ? maximumHeight()
          : previewHeight() + (event.key === 'ArrowUp' ? step : -step)
    )
    saveHeight()
  }
  const [loading, setLoading] = createSignal(false)
  const [audioLoading, setAudioLoading] = createSignal(false)
  const [playing, setPlaying] = createSignal(false)
  const playButtonIcon = createMemo(() =>
    audioLoading() ? (
      <RefreshCwIcon size={14} class="animate-spin" />
    ) : playing() ? (
      <PauseIcon size={14} />
    ) : (
      <PlayIcon size={14} />
    )
  )
  const [progress, setProgress] = createSignal(0)
  const [duration, setDuration] = createSignal(0)
  const [volume, setVolume] = createSignal(1)
  const [muted, setMuted] = createSignal(false)

  const [zoom, setZoom] = createSignal(1)
  const [viewStart, setViewStart] = createSignal(0)
  const totalDuration = () => duration() || props.row?.duration || 0
  const viewLength = () => totalDuration() / zoom()
  const maxViewStart = () => Math.max(0, totalDuration() - viewLength())
  const visibleStart = () => Math.min(viewStart(), maxViewStart())

  function changeZoom(next: number): void {
    const start = visibleStart()
    const length = viewLength()
    const playhead = progress()
    const anchor = playhead >= start && playhead <= start + length ? playhead : start + length / 2
    const relative = length > 0 ? (anchor - start) / length : 0
    setZoom(Math.min(16, Math.max(1, next)))
    setViewStart(Math.max(0, Math.min(maxViewStart(), anchor - relative * viewLength())))
  }

  // Selected playback region, in seconds. Null = whole file.
  const [selStart, setSelStart] = createSignal<number | null>(null)
  const [selEnd, setSelEnd] = createSignal<number | null>(null)
  let dragStartX = 0
  let dragStartTime = 0
  let dragSourcePath = ''
  let dragging = false
  let dragMoved = false

  // Bumped when a region is committed or cleared (not on every mousemove while dragging).
  const [regionVersion, setRegionVersion] = createSignal(0)
  const bumpRegion = (): number => setRegionVersion((v) => v + 1)

  let currentToken = 0
  let detailToken = 0
  let detailPendingPath = ''
  let loadedWaveformPath = ''
  let rafId: number | undefined
  let playheadTimer: ReturnType<typeof setTimeout> | undefined
  let lastLoadedPath = ''
  let loadedAudioPath = ''
  let loadDebounceTimer: ReturnType<typeof setTimeout> | undefined
  const [loadError, setLoadError] = createSignal<string | null>(null)

  // The overview comes from the main process (streamed through ffmpeg and cached),
  // so long files never have to be downloaded and decoded here.
  async function loadWaveform(row: SoundRow): Promise<void> {
    const token = ++currentToken
    setLoading(true)
    setLoadError(null)
    loadedWaveformPath = ''
    setWaveform(null)
    try {
      const res = await window.api.getWaveformPeaks(row.path)
      if (token !== currentToken) return
      if (res.duration && res.duration > 0) setDuration(res.duration)
      loadedWaveformPath = row.path
      setWaveform(res)
    } catch (err) {
      if (token !== currentToken) return
      const msg = err instanceof Error ? err.message : String(err)
      // A newer selection cancelled this one; nothing to report.
      if (!msg.includes('cancelled'))
        setLoadError(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      if (token === currentToken) setLoading(false)
    }
  }

  function resizeCanvas(): void {
    if (!canvas || !canvasWrap) return
    const rect = canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const targetWidth = Math.floor(rect.width * dpr)
    const targetHeight = Math.floor(rect.height * dpr)

    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth
      canvas.height = targetHeight
      draw()
    }
  }

  function draw(): void {
    if (!canvas) return
    if (canvas.width === 0 || canvas.height === 0) {
      resizeCanvas()
      if (canvas.width === 0 || canvas.height === 0) return
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1
    const width = canvas.width / dpr
    const height = canvas.height / dpr

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    const data = (zoom() > 1 && waveformDetail()) || waveform()
    const scale = displayScale() * displayGain()
    const colors = readCanvasTheme()
    const dur = totalDuration()
    const left = visibleStart()
    const length = viewLength()
    const xAt = (time: number) => (length > 0 ? ((time - left) / length) * width : 0)
    const laneHeight = height / channelCount()
    const detail = spectralDetail()
    const layer = props.spectral ? (detail && detail.data.start <= left + 1e-8 &&
      detail.data.seconds !== null && detail.data.start + detail.data.seconds >= left + length - 1e-8
      ? detail : spectralOverview()) : undefined
    if (layer && length > 0 && dur > 0) {
      const span = layer.data.seconds ?? dur
      const from = Math.max(left, layer.data.start), to = Math.min(left + length, layer.data.start + span)
      if (to > from) ctx.drawImage(layer.canvas, (from - layer.data.start) / span * layer.data.width,
        0, (to - from) / span * layer.data.width, layer.data.height, xAt(from), 0, (to - from) / length * width, height)
    }

    // Baseline axis line
    ctx.strokeStyle = colors.border
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let channel = 0; channel < channelCount(); channel++) {
      const mid = (channel + 0.5) * laneHeight
      ctx.moveTo(0, mid)
      ctx.lineTo(width, mid)
      if (channel) {
        ctx.moveTo(0, channel * laneHeight + 0.5)
        ctx.lineTo(width, channel * laneHeight + 0.5)
      }
    }
    ctx.stroke()

    const start = selStart()
    const end = selEnd()
    const hasSel =
      start !== null && end !== null && dur > 0 && Math.abs(end - start) >= MIN_REGION_SEC

    const accentColor = colors.accent

    // Draw selection background
    if (hasSel) {
      const x1 = xAt(Math.min(start!, end!))
      const x2 = xAt(Math.max(start!, end!))
      ctx.fillStyle = colors.selection
      ctx.fillRect(x1, 0, x2 - x1, height)
    }

    const playhead = progress()

    // Draw bars if peaks are computed
    for (let channel = 0; channel < channelCount(); channel++) {
      const p = data?.channels[channel]
      const mid = (channel + 0.5) * laneHeight
      if (p?.length && dur > 0) {
        const binDuration = dur / p.length
        const barWidth = (binDuration / length) * width
        const first = Math.floor(left / binDuration)
        const last = Math.min(p.length, Math.ceil((left + length) / binDuration))
        const stride = Math.max(1, Math.ceil(1 / barWidth))
        ctx.fillStyle = layer ? '#ffffff' : accentColor
        ctx.globalAlpha = layer ? 0.85 : 1
        for (let i = first; i < last; i += stride) {
          const endBin = Math.min(last, i + stride)
          let peak = p[i]
          for (let bin = i + 1; bin < endBin; bin++) peak = Math.max(peak, p[bin])
          const h = Math.max(1, Math.min(1, peak * scale) * (laneHeight * 0.8))
          const x = xAt(i * binDuration)
          const w = Math.max(1, (endBin - i) * barWidth - 1)
          ctx.fillRect(x, mid - h / 2, w, h)
        }
        ctx.globalAlpha = 1
      }
      if (laneHeight >= 18) {
        ctx.fillStyle = colors.panelHeader
        ctx.fillRect(2, channel * laneHeight + 2, 34, 14)
        ctx.fillStyle = colors.muted
        ctx.font = '10px JetBrains Mono, monospace'
        ctx.textBaseline = 'top'
        ctx.fillText(`CH ${channel + 1}`, 5, channel * laneHeight + 4)
      }
    }

    if (layer) {
      const maxHz = layer.data.maxHz
      ctx.font = '10px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
      for (const hz of [...new Set([maxHz, 4000, 1000, 250, 40])].filter(hz => hz <= maxHz)) {
        const y = Math.max(7, Math.min(height - 7, (1 - Math.log(hz / 40) / Math.log(maxHz / 40)) * height))
        ctx.fillStyle = colors.muted
        ctx.fillText(hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`, width - 5, y)
      }
      ctx.textAlign = 'left'
    }

    // Draw selection borders
    if (hasSel) {
      const x1 = xAt(Math.min(start!, end!))
      const x2 = xAt(Math.max(start!, end!))
      ctx.strokeStyle = accentColor
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(x1, 0)
      ctx.lineTo(x1, height)
      ctx.moveTo(x2, 0)
      ctx.lineTo(x2, height)
      ctx.stroke()
    }

    // Draw active playhead needle
    if (dur > 0 && playhead >= left && playhead <= left + length) {
      const playheadX = Math.round(xAt(playhead))
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(playheadX, 0)
      ctx.lineTo(playheadX, height)
      ctx.stroke()

      // Small cursor handle at top
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.arc(playheadX, 3.5, 3.5, 0, Math.PI * 2)
      ctx.fill()
    }

    const point = props.row?.syncPoint
    const syncTime = point ? point.sample / point.sampleRate : undefined
    if (syncTime !== undefined && loadedWaveformPath === props.row?.path &&
        syncTime >= left && syncTime <= left + length) {
      const x = Math.max(1, Math.min(width - 1, Math.round(xAt(syncTime))))
      ctx.strokeStyle = '#77bf8b'
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
      ctx.stroke()
      ctx.fillStyle = '#77bf8b'
      ctx.beginPath()
      ctx.moveTo(x, height - 9)
      ctx.lineTo(x - 6, height)
      ctx.lineTo(x + 6, height)
      ctx.closePath()
      ctx.fill()
    }

    ctx.restore()
  }

  createEffect(() => {
    waveform()
    progress()
    duration()
    selStart()
    selEnd()
    draw()
  })

  createEffect(() => {
    const path = spectralSource(), enabled = props.spectral
    spectralRevision()
    if (path !== spectralPath) {
      spectralPath = path; setSpectralOverview(undefined); setSpectralDetail(undefined)
    }
    setSpectralError('')
    if (!enabled || !path || !waveform() || loadedWaveformPath !== path) {
      setSpectralLoading(false)
      return
    }
    const start = zoom() > 1 ? visibleStart() : 0, seconds = zoom() > 1 ? viewLength() : null
    if (seconds !== null && (!waveformDetail() || seconds <= 0)) { setSpectralLoading(false); return }
    const cached = untrack(() => seconds === null ? spectralOverview() : spectralDetail())
    if (cached && cached.data.start === start && cached.data.seconds === seconds) { setSpectralLoading(false); return }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      setSpectralLoading(true)
      const url = new URL(window.api.audioUrl(path))
      url.searchParams.set('preview', 'spectral')
      if (seconds !== null) { url.searchParams.set('start', String(start)); url.searchParams.set('seconds', String(seconds)) }
      void fetch(url, { signal: controller.signal }).then(async response => {
        if (!response.ok) throw new Error(await response.text())
        const data = decodeSpectrogram(new Uint8Array(await response.arrayBuffer()))
        if (controller.signal.aborted) return
        if (data.start !== start || data.seconds !== seconds) throw new Error('Spectral response bounds changed')
        const image = spectralLayer(data)
        if (seconds === null) setSpectralOverview(image)
        else setSpectralDetail(image)
      }).catch(error => {
        if (!controller.signal.aborted) setSpectralError(error instanceof Error ? error.message : 'Spectral analysis unavailable')
      }).finally(() => { if (!controller.signal.aborted) setSpectralLoading(false) })
    }, 150)
    onCleanup(() => { clearTimeout(timer); controller.abort() })
  })

  createEffect(() => {
    const row = props.row
    if (row?.path !== lastLoadedPath) {
      currentToken++
      detailToken++
      detailPendingPath = ''
      loadedWaveformPath = ''
      setWaveformDetail(null)
      setZoom(1)
      setViewStart(0)
    }
    if (!row) {
      lastLoadedPath = ''
      loadedAudioPath = ''
      clearTimeout(loadDebounceTimer)
      currentToken++
      setLoadError(null)
      setWaveform(null)
      setDuration(0)
      setSelStart(null)
      setSelEnd(null)
      bumpRegion()
      cancelAnimationFrame(rafId!)
      if (player) {
        player.pause()
        player.load()
        setProgress(0)
        setPlaying(false)
      }
      return
    }

    if (row.path === lastLoadedPath) {
      return
    }

    lastLoadedPath = row.path
    setDuration(row.duration ?? 0)
    setSelStart(null)
    setSelEnd(null)
    bumpRegion()
    cancelAnimationFrame(rafId!)

    if (player) {
      ensureAudioSource(row)
      setProgress(0)
      setPlaying(false)
    }

    clearTimeout(loadDebounceTimer)

    loadDebounceTimer = setTimeout(() => {
      loadWaveform(row)
    }, 50)
  })

  createEffect(() => {
    const row = props.row
    if (
      zoom() <= 1 ||
      !row ||
      !waveform() ||
      loadedWaveformPath !== row.path ||
      waveformDetail() ||
      detailPendingPath === row.path
    )
      return
    const token = ++detailToken
    detailPendingPath = row.path
    // Keep the compact overview visible while only this selected sound gains zoom detail.
    void window.api
      .getWaveformPeaks(row.path, 'detail')
      .then((data) => {
        if (token === detailToken) setWaveformDetail(data)
      })
      .catch((error) => {
        if (token !== detailToken || String(error).includes('cancelled')) return
        showToast({
          type: 'error',
          title: 'Could not load waveform detail',
          message: String(error)
        })
      })
      .finally(() => {
        if (token === detailToken) detailPendingPath = ''
      })
  })

  function regionBounds(): { start: number; end: number } | null {
    const s = selStart()
    const e = selEnd()
    if (s === null || e === null) return null
    const start = Math.min(s, e)
    const end = Math.max(s, e)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < MIN_REGION_SEC) return null
    return { start, end }
  }

  function clearRegion(): void {
    setSelStart(null)
    setSelEnd(null)
    bumpRegion()
  }

  function copyRegionTimes(): void {
    const current = regionBounds()
    if (!current) return
    try {
      window.api.writeClipboardText(formatRegionClipboard(current))
      showToast({ type: 'success', title: 'Selection times copied', message: 'Paste In/Out in an automatic Spot macro.' })
    } catch {
      showToast({ type: 'error', title: 'Could not copy selection times', message: 'The clipboard is unavailable. Your selection was not changed.' })
    }
  }

  function onAudioLoaded(): void {
    if (player && isFinite(player.duration) && player.duration > 0) {
      setDuration(player.duration)
    }
  }

  // Starts playback, snapping into the selected region first if the playhead
  // sits outside it (e.g. after the file ended, or paused before the region).
  function ensureAudioSource(row: SoundRow): boolean {
    if (loadedAudioPath === row.path) return false
    loadedAudioPath = row.path
    player.load(window.api.audioUrl(row.path), row.duration)
    player.setPlaybackRange(null, props.loopPlayback)
    return true
  }

  function startPlayback(): void {
    const row = props.row
    if (!row) return
    const changed = ensureAudioSource(row)
    const region = changed ? null : regionBounds()
    if (
      region &&
      (player.ended || player.currentTime < region.start || player.currentTime >= region.end)
    ) {
      player.currentTime = region.start
    }
    playAudio()
  }

  function togglePlay(): void {
    if (!player || !props.row) return
    if (audioLoading()) {
      player.pause()
      return
    }
    if (player.paused) {
      startPlayback()
    } else {
      player.pause()
    }
  }

  const canPrepareAndSpot = (): boolean => (!!props.row || (props.selectedCount ?? 0) > 1) && !!props.onDirectSpot &&
    !props.directSpotBusy && !props.syncPointBusy

  const canSetSyncPoint = (): boolean => !!props.row && !!props.onSyncPointChange &&
    (props.selectedCount ?? 1) <= 1 && !props.syncPointBusy && !props.directSpotBusy &&
    Number.isSafeInteger(props.row.sample_rate) && props.row.sample_rate! > 0 && (props.row.duration ?? 0) > 0

  function addSyncPoint(): void {
    if (!canSetSyncPoint()) return
    // Read the audio clock directly; the displayed playhead updates only once per animation frame.
    const seconds = player.currentTime
    void props.onSyncPointChange?.(props.row!.path, seconds)
  }

  function prepareAndSpot(): void {
    if (!canPrepareAndSpot()) return
    player.pause()
    props.onDirectSpot?.(regionBounds())
  }

  function timeFromEvent(e: MouseEvent): number {
    if (!canvas) return 0
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0) return 0
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    return visibleStart() + frac * viewLength()
  }

  function onPointerDown(e: MouseEvent): void {
    if (e.button !== 0) return
    const row = props.row
    const dur = duration() || props.row?.duration || 0
    if (!canvas || !row || dur <= 0) return
    if (duration() <= 0 && dur > 0) setDuration(dur)
    dragging = true
    dragMoved = false
    dragStartX = e.clientX
    dragStartTime = timeFromEvent(e)
    dragSourcePath = row.path
    setSelStart(dragStartTime)
    setSelEnd(dragStartTime)
    window.addEventListener('mousemove', onPointerMove)
    window.addEventListener('mouseup', onPointerUp)
  }

  function onPointerMove(e: MouseEvent): void {
    if (!dragging || props.row?.path !== dragSourcePath) return
    if (!dragMoved && Math.abs(e.clientX - dragStartX) > DRAG_THRESHOLD_PX) {
      dragMoved = true
      player.pause()
    }
    setSelEnd(timeFromEvent(e))
  }

  function onPointerUp(e: MouseEvent): void {
    dragging = false
    window.removeEventListener('mousemove', onPointerMove)
    window.removeEventListener('mouseup', onPointerUp)
    const row = props.row
    if (!player || !row || row.path !== dragSourcePath) return
    ensureAudioSource(row)

    const endTime = timeFromEvent(e)
    const isDrag = dragMoved && Math.abs(endTime - dragStartTime) >= MIN_REGION_SEC
    let seekTo = endTime

    if (!isDrag) {
      // Plain click clears the region and seeks; Auto-play can start paused audio.
      setSelStart(null)
      setSelEnd(null)
      bumpRegion()
    } else {
      const s = Math.min(dragStartTime, endTime)
      const eTime = Math.max(dragStartTime, endTime)
      setSelStart(s)
      setSelEnd(eTime)
      bumpRegion()
      player.pause()
      seekTo = s
    }
    // Commit bounds before seeking. A region stays paused until an explicit Play;
    // only a plain click may start AutoPlay.
    player.setPlaybackRange(regionBounds(), props.loopPlayback)
    player.currentTime = seekTo
    setProgress(player.currentTime)
    if (!isDrag && props.autoPlay && (props.selectedCount ?? 1) <= 1) playAudio()
  }

  // Loop Playback repeats the selection, or the full file without a selection.
  // Looping runs on the audio thread, including when the window is unfocused.
  createEffect(() => {
    regionVersion()
    player.setPlaybackRange(untrack(regionBounds), props.loopPlayback)
  })

  createEffect(() => {
    player.playbackRate = props.varispeed
  })

  createEffect(() => {
    player.setSumToMono(props.sumToMono)
  })

  createEffect(() => {
    void player.setEarProtection(props.earProtection === true)
  })

  function playheadTick(): void {
    if (!player) return

    if (!player.paused && !player.ended) {
      setProgress(player.currentTime)
      if (document.hasFocus()) rafId = requestAnimationFrame(playheadTick)
      else playheadTimer = setTimeout(playheadTick, 1000)
    }
  }

  function onAudioPlay(): void {
    setPlaying(true)
    if (loadedAudioPath) props.onPlaybackStarted?.(loadedAudioPath)
    cancelAnimationFrame(rafId!)
    clearTimeout(playheadTimer)
    rafId = requestAnimationFrame(playheadTick)
  }

  function onAudioPause(): void {
    setPlaying(false)
    cancelAnimationFrame(rafId!)
    clearTimeout(playheadTimer)
    if (player) setProgress(player.currentTime)
  }

  function onAudioEnded(): void {
    setPlaying(false)
    cancelAnimationFrame(rafId!)
    clearTimeout(playheadTimer)
    setProgress(player.currentTime)
  }

  function syncPreviewVolume(): void {
    player.setVolume(muted() ? 0 : volume())
  }

  function reportPlaybackError(error: unknown): void {
    showToast({
      type: 'error',
      title: 'Could not load audio preview',
      message: error instanceof Error ? error.message : String(error)
    })
  }

  function playAudio(): void {
    syncPreviewVolume()
    void player.play().catch(() => {
      /* The player reports failures through reportPlaybackError once. */
    })
  }

  function updateVarispeed(percent: number): void {
    props.onVarispeedChange(validateVarispeed(Number((1 + percent / 100).toFixed(3))))
  }

  function updateVolume(val: number): void {
    if (!Number.isFinite(val)) return
    const value = Math.max(0, Math.min(MAX_PREVIEW_VOLUME, val))
    setVolume(value)
    // Dragging the slider while muted should unmute, otherwise the slider
    // moves but playback stays silent.
    if (muted() && value > 0) setMuted(false)
    syncPreviewVolume()
  }

  function toggleMute(): void {
    const next = !muted()
    setMuted(next)
    syncPreviewVolume()
  }

  let resizeObserver: ResizeObserver | undefined

  createEffect(() => {
    const space = props.resizeSpace
    updateHeightLimit()
    if (space && resizeObserver) {
      resizeObserver.observe(space)
      onCleanup(() => resizeObserver?.unobserve(space))
    }
  })

  onMount(() => {
    props.onApi?.({
      togglePlay,
      prepareAndSpot,
      addSyncPoint,
      clearRegion,
      play: startPlayback,
      hasRegion: () => loadedAudioPath === props.row?.path && regionBounds() !== null,
      reload: () => {
        setSpectralOverview(undefined); setSpectralDetail(undefined)
        setSpectralRevision(value => value + 1)
        const row = props.row
        const position = player.currentTime
        loadedAudioPath = ''
        if (row) {
          ensureAudioSource(row)
          player.setPlaybackRange(regionBounds(), props.loopPlayback)
          player.currentTime = position
          setProgress(position)
        }
      },
      pause: () => {
        if (player) {
          player.pause()
          cancelAnimationFrame(rafId!)
        }
      }
    })

    if (canvasWrap) {
      updateHeightLimit()
      resizeCanvas()
      resizeObserver = new ResizeObserver(() => {
        updateHeightLimit()
        resizeCanvas()
      })
      resizeObserver.observe(canvasWrap)
      if (dock) resizeObserver.observe(dock)
      if (dock?.parentElement) resizeObserver.observe(dock.parentElement)
      if (props.resizeSpace) resizeObserver.observe(props.resizeSpace)
    }
    const blur = () => finishHeightResize()
    const focus = () => {
      if (!player.paused) {
        clearTimeout(playheadTimer)
        cancelAnimationFrame(rafId!)
        rafId = requestAnimationFrame(playheadTick)
      }
    }
    window.addEventListener('blur', blur)
    window.addEventListener('focus', focus)
    onCleanup(() => window.removeEventListener('blur', blur))
    onCleanup(() => window.removeEventListener('focus', focus))
  })

  onCleanup(() => {
    currentToken++
    detailToken++
    finishHeightResize()
    player?.pause()
    player.dispose()
    cancelAnimationFrame(rafId!)
    clearTimeout(loadDebounceTimer)
    clearTimeout(playheadTimer)
    resizeObserver?.disconnect()
    window.removeEventListener('mousemove', onPointerMove)
    window.removeEventListener('mouseup', onPointerUp)
  })

  const region = (): { start: number; end: number } | null => regionBounds()

  return (
    <div
      id="waveform-preview-dock"
      ref={dock}
      class="bg-[var(--bg-panel-header)] border-t border-[var(--border-color)] flex flex-col shrink-0 select-none z-10"
    >
      <div
        id="waveform-height-handle"
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label="Resize waveform preview"
        aria-controls="waveform-canvas-container"
        aria-valuemin={MIN_WAVEFORM_HEIGHT}
        aria-valuemax={maximumHeight()}
        aria-valuenow={Math.round(previewHeight())}
        class="h-2 shrink-0 w-full cursor-row-resize touch-none flex items-center justify-center hover:bg-[var(--accent-subtle)] focus-visible:outline focus-visible:outline-[var(--accent-color)]"
        title="Drag up to enlarge the waveform; drag down to reduce it. Arrow keys also resize."
        onPointerDown={startHeightResize}
        onPointerMove={moveHeightResize}
        onPointerUp={(event) => finishHeightResize(false, event.pointerId)}
        onPointerCancel={(event) => finishHeightResize(true, event.pointerId)}
        onLostPointerCapture={(event) => finishHeightResize(false, event.pointerId)}
        onKeyDown={onResizeKey}
      >
        <span class="w-12 h-px bg-[var(--border-color)] pointer-events-none" />
      </div>
      {/* Waveform Canvas Area - Extra breathing room & height */}
      <div
        class="studio-waveform flex w-full shrink-0 overflow-hidden"
        style={{ height: `${previewHeight()}px` }}
      >
        <div
          class="flex w-5 shrink-0 items-stretch justify-center border-r border-[var(--border-color)] py-1.5"
        >
          <input
            id="waveform-display-gain"
            type="range"
            min={0}
            max={48}
            step={0.5}
            value={displayGainDb()}
            disabled={!waveform()}
            class="waveform-gain-slider"
            aria-label="Waveform vertical zoom"
            aria-orientation="vertical"
            aria-controls="waveform-canvas"
            aria-valuetext={`${displayGainDb()} dB (display only)`}
            title={`Waveform vertical zoom: +${displayGainDb()} dB. Display only. Option-click or double-click to reset.`}
            onInput={(event) => setDisplayGainDb(Number(event.currentTarget.value))}
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => {
              if (event.altKey) {
                event.preventDefault()
                setDisplayGainDb(0)
              }
            }}
            onDblClick={() => setDisplayGainDb(0)}
          />
        </div>
        <div
          id="waveform-canvas-container"
          class="relative flex-1 min-w-0 cursor-crosshair overflow-hidden px-2 py-1.5"
          ref={canvasWrap}
          onMouseDown={onPointerDown}
        >
          <canvas
            id="waveform-canvas"
            ref={canvas}
            class="w-full h-full block"
            role="img"
            aria-label={`${props.spectral ? 'Global source spectrogram over ' : 'Normalized waveform with '}${channelCount()} channels displayed, visual gain +${displayGainDb()} dB`}
            title={props.spectral ? 'Global source spectrogram: low frequencies are red, high frequencies dark blue. Waveforms remain editable.' : 'Normalized waveform display. Vertical zoom affects the drawing only.'}
          />
          <Show when={props.spectral && (spectralLoading() || spectralError())}>
            <span id="waveform-spectral-status" role="status"
              class="absolute right-2 top-2 px-1 rounded bg-black/75 text-xs text-[var(--text-muted)] pointer-events-none"
              title={spectralError() || undefined}>
              {spectralError() ? 'Spectral unavailable' : 'Spectral…'}
            </span>
          </Show>
          {loadError() && !loading() && (
            <div
              id="waveform-error-overlay"
              class="absolute inset-0 flex items-center justify-center px-6 text-center text-md text-red-300 bg-[var(--bg-input)]/80"
            >
              Couldn't read this file: {loadError()}
            </div>
          )}
          {loading() && (
            <div
              id="waveform-loading-overlay"
              class="absolute inset-0 flex items-center justify-center gap-2 bg-[var(--bg-input)]/80 backdrop-blur-xs text-md text-[var(--text-muted)]"
            >
              <RefreshCwIcon size={16} class="animate-spin text-[var(--accent-color)]" />
              <span>Generating waveform…</span>
            </div>
          )}
        </div>
      </div>

      {/* Playback / Export Sub-Toolbar */}
      <div
        id="waveform-footer-toolbar"
        class="min-h-[36px] px-3.5 py-1 bg-[var(--bg-panel-header)] border-t border-[var(--border-color)] flex items-center gap-2 shrink-0 overflow-x-auto whitespace-nowrap [&_button]:text-sm! [&_button]:leading-5!"
      >
        <Button
          id="waveform-play-pause-btn"
          variant="primary"
          size="xs"
          onClick={togglePlay}
          disabled={!props.row}
          icon={playButtonIcon()}
          title={
            audioLoading() ? 'Cancel audio loading' : playing() ? 'Pause (Space)' : 'Play (Space)'
          }
        >
          <span>{audioLoading() ? 'Loading…' : playing() ? 'Pause' : 'Play'}</span>
        </Button>

        <div
          id="waveform-time-readout"
          class="font-mono text-sm text-[var(--text-muted)] tabular-nums flex items-center gap-1 shrink-0"
        >
          <span class="text-[var(--accent-color)] font-medium">{formatTime(progress())}</span>
          <span class="text-[var(--text-muted)]/40 mx-0.5">/</span>
          <span>{formatTime(duration())}</span>
        </div>

        <Show when={props.row}>
          <div
            class="flex items-center gap-2 flex-1 min-w-0 overflow-x-auto dcc-scroll [&>button]:shrink-0"
            aria-label="Waveform controls"
            onKeyDown={(event) => event.stopPropagation()}
          >
            <Button
              size="xs"
              aria-label="Zoom out waveform"
              disabled={zoom() <= 1}
              onClick={() => changeZoom(zoom() / 2)}
            >
              −
            </Button>
            <Button
              size="xs"
              aria-label="Zoom in waveform"
              disabled={!waveform()?.channels[0]?.length || zoom() >= 16}
              onClick={() => changeZoom(zoom() * 2)}
            >
              +
            </Button>
            <Button
              size="xs"
              aria-label="Show full waveform"
              disabled={zoom() <= 1}
              onClick={() => changeZoom(1)}
            >
              {zoom() === 1 ? 'Full' : `${zoom()}× · Reset`}
            </Button>
            <IconButton
              id="waveform-ear-protection-btn"
              size="xs"
              aria-label="Ear Protection"
              aria-pressed={props.earProtection === true}
              tooltip={props.earProtection
                ? 'Ear Protection ON — Holds a stable listening level for this sound, with peak limiting. Quiet recordings are not boosted. Listening only; exports and Pro Tools media stay unchanged.'
                : 'Ear Protection OFF — Perceptual attenuation and peak limiting for listening only. Quiet recordings are not boosted; exports and Pro Tools media stay unchanged.'}
              onClick={props.onToggleEarProtection}
            >
              <EarProtectionIcon active={props.earProtection === true} />
            </IconButton>
            <div
              id="waveform-volume-control"
              class="flex items-center gap-2 h-7 min-w-[11.25rem]"
              title="Volume — Option + click or double-click slider to reset to 100%"
            >
              <IconButton
                id="waveform-mute-btn"
                size="xs"
                onClick={toggleMute}
                tooltip={muted() ? 'Unmute' : 'Mute'}
              >
                {muted() || volume() === 0 ? <VolumeXIcon size={14} /> : <Volume2Icon size={14} />}
              </IconButton>
              <input
                id="waveform-volume-slider"
                aria-label="Preview volume"
                type="range"
                min="0"
                max={MAX_PREVIEW_VOLUME}
                step="0.01"
                value={muted() ? 0 : volume()}
                onInput={(e) => updateVolume(parseFloat(e.currentTarget.value))}
                onPointerDown={(event) => {
                  if (event.altKey) {
                    event.preventDefault()
                    updateVolume(1)
                  }
                }}
                onClick={(event) => {
                  if (event.altKey) updateVolume(1)
                }}
                onDblClick={() => updateVolume(1)}
                style={{ width: '18rem' }}
                class="min-w-0 accent-[var(--accent-color)] h-2 cursor-pointer"
              />
              <span
                id="waveform-volume-readout"
                class="font-mono text-sm text-[var(--text-muted)] tabular-nums w-10 shrink-0 text-right select-none"
              >
                {muted() ? '0%' : `${Math.round(volume() * 100)}%`}
              </span>
            </div>
            <div
              id="waveform-varispeed-control"
              class="flex items-center gap-2 h-7 min-w-[14.75rem]"
              title="Varispeed −99% to +200% (0.01× to 3× normal speed). Option + click resets to 0%. Applies to playback and prepared media."
            >
              <label for="waveform-varispeed-slider" aria-label="Varispeed"
                class="flex items-center justify-center w-5 shrink-0 text-[var(--text-muted)]">
                <Gauge size={20} stroke-width={1.8} aria-hidden="true" />
              </label>
              <input
                id="waveform-varispeed-slider"
                type="range"
                aria-label="Varispeed"
                aria-valuetext={varispeedLabel(props.varispeed)}
                min={Math.round((MIN_VARISPEED - 1) * 100)}
                max={Math.round((MAX_VARISPEED - 1) * 100)}
                step="0.1"
                value={Number(((props.varispeed - 1) * 100).toFixed(1))}
                style={{ width: '27rem' }}
                class="min-w-0 accent-[var(--accent-color)] h-2 cursor-pointer"
                onPointerDown={(event) => {
                  if (event.altKey) {
                    event.preventDefault()
                    updateVarispeed(0)
                  }
                }}
                onClick={(event) => {
                  if (event.altKey) updateVarispeed(0)
                }}
                onInput={(event) => updateVarispeed(Number(event.currentTarget.value))}
              />
              <span
                id="waveform-varispeed-readout"
                class="font-mono text-sm tabular-nums w-14 shrink-0 text-left select-none"
              >
                {varispeedLabel(props.varispeed)}
              </span>
            </div>
            <Show when={zoom() > 1}>
              <input
                class="w-36 shrink-0 accent-[var(--accent-color)]"
                type="range"
                aria-label="Scroll waveform"
                min={0}
                max={maxViewStart()}
                step="any"
                value={visibleStart()}
                onInput={(e) => setViewStart(Number(e.currentTarget.value))}
              />
            </Show>
          </div>
        </Show>

        {region() && (
          <span
            id="waveform-region-chip"
            class="inline-flex items-center gap-1.5 h-7 px-2 py-0 rounded-[3px] bg-[var(--accent-color)]/15 border border-[var(--accent-color)]/30 text-sm font-mono text-[var(--text-main)] shrink-0"
          >
            <span id="waveform-region-time-bounds">
              {formatRegionClipboard(region()!).replace('\t', ' – ')}
            </span>
            <button id="waveform-region-copy-btn" type="button"
              class="w-4 h-4 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-white transition-colors cursor-pointer"
              aria-label="Copy selection In/Out" title="Copy selection In/Out (mm:ss:ms)" onClick={copyRegionTimes}>
              <ClipboardCopy size={12} aria-hidden="true" />
            </button>
            <button
              id="waveform-region-clear-btn"
              type="button"
              class="w-4 h-4 flex items-center justify-center rounded text-[var(--text-muted)] hover:text-white transition-colors cursor-pointer"
              title="Clear region selection"
              onClick={clearRegion}
            >
              <XIcon size={12} />
            </button>
          </span>
        )}

        <div
          id="waveform-footer-actions"
          class="ml-auto flex justify-end items-center gap-2 shrink-0"
        >
          <Show when={props.onDirectSpot}>
            <Show when={(props.clipGainDb ?? 0) !== 0}>
              <span id="waveform-clip-gain" class="text-sm tabular-nums text-[var(--text-main)]"
                title="Macro gain rendered into Pro Tools media">
                Clip Gain {clipGainLabel(props.clipGainDb)}
              </span>
            </Show>
            <Show when={props.onSyncPointChange}>
              <Show when={props.row?.syncPoint}>
                <button id="waveform-remove-sync-point-btn" type="button"
                  class="flex items-center justify-center w-6 h-6 text-[var(--text-muted)] hover:text-white disabled:opacity-40 disabled:cursor-default"
                  disabled={!canSetSyncPoint()} aria-label="Remove Sync Point" title="Remove saved Sync Point"
                  onClick={() => { if (canSetSyncPoint()) void props.onSyncPointChange?.(props.row!.path, null) }}>
                  <XIcon size={12} />
                </button>
              </Show>
              <Button id="waveform-add-sync-point-btn" size="xs" disabled={!canSetSyncPoint()}
                title={props.row?.syncPoint
                  ? `Replace saved Sync Point (${formatTime(props.row.syncPoint.sample / props.row.syncPoint.sampleRate)}) with the current playhead (⌘,). Pro Tools time selections take priority.`
                  : 'Save the current library playhead as a Sync Point (⌘,). Align it with the Pro Tools cursor on single-clip sends; time selections take priority.'}
                onClick={addSyncPoint}>
                Add Sync Point
              </Button>
            </Show>
            <Button
              id="waveform-prepare-spot-btn"
              variant="primary"
              size="xs"
              disabled={!canPrepareAndSpot()}
              title={
                (props.selectedCount ?? 0) > 1
                  ? `Place ${props.selectedCount} complete sounds consecutively on the selected Pro Tools track (⌘B / Ctrl+B)`
                  : regionBounds()
                  ? 'Place the selected region in Pro Tools (⌘B / Ctrl+B)'
                  : 'Place the whole file in Pro Tools (⌘B / Ctrl+B)'
              }
              onClick={prepareAndSpot}
            >
              {props.directSpotBusy ? 'Spotting…' : 'Prepare & Spot'}
            </Button>
          </Show>
        </div>
      </div>
    </div>
  )
}
