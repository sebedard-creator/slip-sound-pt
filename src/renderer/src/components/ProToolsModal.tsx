import { createSignal, For, onCleanup, Show } from 'solid-js'
import type { ProjectSettings } from '../../../shared/projects'
import type { SoundRow } from '../../../preload'
import {
  SESSION_BIT_DEPTHS, SESSION_SAMPLE_RATES,
  type ProToolsTarget, type ProToolsTransfer, type SessionAudioProfile, type TransferRegion
} from '../../../shared/proTools'
import { Modal } from './ui/Modal'
import { Button } from './ui/Button'

const profileKey = 'slipsound:protools-profile'
const control = 'bg-[#333d48] border border-[#616f7e] rounded px-2 py-1 w-full'

function loadProfile(): SessionAudioProfile {
  const fallback: SessionAudioProfile = { sampleRate: 48000, bitDepth: 24, channels: 'interleaved' }
  try {
    const saved = JSON.parse(localStorage.getItem(profileKey) ?? 'null')
    return {
      sampleRate: SESSION_SAMPLE_RATES.find(rate => rate === saved?.sampleRate) ?? fallback.sampleRate,
      bitDepth: SESSION_BIT_DEPTHS.find(depth => depth === saved?.bitDepth) ?? fallback.bitDepth,
      channels: saved?.channels === 'split-mono' ? 'split-mono' : fallback.channels
    }
  } catch {
    return fallback
  }
}

export default function ProToolsModal(props: { row: SoundRow; region: TransferRegion | null; project?: ProjectSettings; onClose: () => void }) {
  const defaults = loadProfile()
  const [profile, setProfile] = createSignal(props.project
    ? { ...defaults, sampleRate: props.project.sampleRate, bitDepth: props.project.bitDepth }
    : defaults)
  const [useRegion, setUseRegion] = createSignal(Boolean(props.region))
  const [start, setStart] = createSignal(String(props.region?.start ?? 0))
  const [end, setEnd] = createSignal(String(props.region?.end ?? props.row.duration ?? ''))
  const [spot, setSpot] = createSignal(false)
  const [reference, setReference] = createSignal('')
  const [track, setTrack] = createSignal('')
  const [preparing, setPreparing] = createSignal(false)
  const [result, setResult] = createSignal<ProToolsTransfer | null>(null)
  const [error, setError] = createSignal('')
  const [spotAvailable, setSpotAvailable] = createSignal<boolean>()
  const [spotting, setSpotting] = createSignal(false)
  const [attempted, setAttempted] = createSignal('')
  const [placement, setPlacement] = createSignal('')
  const [target, setTarget] = createSignal<ProToolsTarget | null>(null)
  const [readingTarget, setReadingTarget] = createSignal(false)
  const [targetError, setTargetError] = createSignal('')
  const [quickAttempt, setQuickAttempt] = createSignal('')
  const busy = () => preparing() || spotting()
  const quickKey = () => JSON.stringify([target()?.token, useRegion() ? [start(), end()] : null])
  const layout = (channels: number | null) => ({ 1: 'Mono', 2: 'Stereo', 6: '5.1' })[channels ?? 0]
  const targetReady = () => Boolean(target()?.name && target()?.position && target()?.channels &&
    (!props.row.channels || props.row.channels === target()?.channels))
  void window.api.proToolsSpotAvailable().then(available => {
    setSpotAvailable(available)
    if (available) void refreshTarget()
  }).catch(() => setSpotAvailable(false))
  function refreshOnFocus(): void {
    if (spotAvailable()) void refreshTarget()
  }
  window.addEventListener('focus', refreshOnFocus)
  onCleanup(() => window.removeEventListener('focus', refreshOnFocus))
  onCleanup(window.api.onProToolsDragError(setError))

  function setFormat(update: Partial<SessionAudioProfile>): void {
    setProfile(previous => ({ ...previous, ...update }))
    setResult(null)
  }

  async function prepare(): Promise<void> {
    if (busy()) return
    setError('')
    setPlacement('')
    setResult(null)
    if ((useRegion() && (!start().trim() || !end().trim())) || (spot() && !reference().trim())) {
      setError('Enter both region boundaries and any enabled BWF timestamp.')
      return
    }
    setPreparing(true)
    try {
      const transfer = await window.api.prepareProTools({
        sourcePath: props.row.path,
        profile: profile(),
        region: useRegion() ? { start: Number(start()), end: Number(end()) } : null,
        spot: spot() ? { timeReference: Number(reference()), track: track().trim() } : undefined
      })
      if (transfer) {
        setResult(transfer)
        try {
          if (!props.project) localStorage.setItem(profileKey, JSON.stringify(transfer.profile))
        } catch {
          // The transfer has already been saved.
        }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPreparing(false)
    }
  }

  async function refreshTarget(): Promise<void> {
    if (readingTarget() || busy()) return
    setReadingTarget(true)
    setTargetError('')
    try {
      setTarget(await window.api.proToolsSpotTarget())
    } catch (failure) {
      setTarget(null)
      setTargetError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setReadingTarget(false)
    }
  }

  async function quickPlace(): Promise<void> {
    const current = target()
    const key = quickKey()
    if (!current || !targetReady() || busy() || readingTarget() || quickAttempt() === key) return
    setError('')
    setPlacement('')
    if (useRegion() && (!start().trim() || !end().trim())) {
      setError('Enter both region boundaries.')
      return
    }
    setSpotting(true)
    try {
      const result = await window.api.quickSpotProTools({
        sourcePath: props.row.path,
        region: useRegion() ? { start: Number(start()), end: Number(end()) } : null
      }, current.token)
      if (!result.retryable) setQuickAttempt(key)
      if (result.error) setError(result.error)
      if (result.message && !result.error) props.onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSpotting(false)
    }
  }

  async function place(id: string): Promise<void> {
    if (busy() || attempted() === id) return
    setError('')
    setPlacement('')
    setSpotting(true)
    try {
      const result = await window.api.spotProToolsTransfer(id)
      if (!result.retryable) setAttempted(id)
      if (result.error) setError(result.error)
      if (result.message) setPlacement(result.message)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSpotting(false)
    }
  }

  async function reveal(id: string): Promise<void> {
    try {
      const failure = await window.api.revealProToolsTransfer(id)
      if (failure) setError(failure)
    } catch (failure) {
      setError(String(failure))
    }
  }

  return (
    <Modal id="protools-transfer" isOpen title="Pro Tools Transfer" width="560px"
      onClose={() => { if (!busy()) props.onClose() }}
      footer={<>
        <Button onClick={() => props.onClose()} disabled={busy()}>Close</Button>
        <Show when={spotAvailable()}>
          <Button variant="primary" onClick={() => void quickPlace()}
            disabled={busy() || readingTarget() || !targetReady() || quickAttempt() === quickKey()}>
            {spotting() ? 'Spotting…' : 'Prepare & Spot'}
          </Button>
        </Show>
      </>}>
      <div class="flex flex-col gap-3">
        <p class="font-semibold break-all">{props.row.filename}</p>
        <Show when={spotAvailable() === false}>
          <p role="status">Direct placement is unavailable. Prepare WAVs below, then import them or drag them into Pro Tools.</p>
        </Show>
        <Show when={spotAvailable()}>
          <div class="flex flex-wrap items-start justify-between gap-2 p-3 bg-[#333d48] rounded">
            <div class="flex flex-col gap-1">
              <Show when={target()} fallback={<span>{readingTarget() ? 'Reading Pro Tools…' : 'Pro Tools target unavailable'}</span>}>
                {current => <>
                  <strong>{current().name ?? 'Select one audio track in Pro Tools.'}
                    {current().channels ? ' · ' + layout(current().channels) : ''}
                  </strong>
                  <span class="text-sm text-[var(--text-muted)]">
                    {current().sampleRate / 1000} kHz · {current().bitDepth === 32 ? '32-bit float' : current().bitDepth + '-bit PCM'}
                    {current().position ? ' · sample ' + current().position : ' · Place a single edit cursor.'}
                  </span>
                  <Show when={current().channels && props.row.channels && current().channels !== props.row.channels}>
                    <span>Select a {layout(props.row.channels) ?? props.row.channels + '-channel'} track for this sound.</span>
                  </Show>
                </>}
              </Show>
              <Show when={targetError()}><p role="alert" class="text-red-300">{targetError()}</p></Show>
            </div>
            <Button onClick={() => void refreshTarget()} disabled={busy() || readingTarget()}>Refresh target</Button>
          </div>
        </Show>
        <fieldset disabled={busy()} class="flex flex-col gap-2">
          <label><input type="checkbox" checked={useRegion()}
            onChange={e => { setUseRegion(e.currentTarget.checked); setResult(null) }} /> Export region</label>
          <Show when={useRegion()}>
            <details class="text-sm">
              <summary class="cursor-pointer">
                Edit region bounds · {Number(start()).toFixed(3)}–{Number(end()).toFixed(3)} s
              </summary>
              <div class="grid grid-cols-2 gap-2">
                <label>Region start (seconds)<input class={control} type="number" min="0" step="any" value={start()}
                  onInput={e => { setStart(e.currentTarget.value); setResult(null) }} /></label>
                <label>Region end (seconds, exclusive)<input class={control} type="number" min="0" step="any" value={end()}
                  onInput={e => { setEnd(e.currentTarget.value); setResult(null) }} /></label>
              </div>
            </details>
          </Show>
        </fieldset>

        <Show when={placement()}><p role="status">{placement()}</p></Show>
        <Show when={error()}><p role="alert" class="text-red-300 break-words">{error()}</p></Show>
        <details open={spotAvailable() === false} class="border-t border-[#616f7e] pt-2">
          <summary class="cursor-pointer">Manual WAV export</summary>
          <div class="flex flex-col gap-3 mt-3">
            <fieldset disabled={busy()} class="grid grid-cols-3 gap-2">
              <label>Session sample rate
                <select class={control} value={profile().sampleRate}
                  onChange={e => setFormat({ sampleRate: Number(e.currentTarget.value) })}>
                  <For each={SESSION_SAMPLE_RATES}>{rate => <option value={rate}>{rate / 1000} kHz</option>}</For>
                </select>
              </label>
              <label>Bit depth
                <select class={control} value={profile().bitDepth}
                  onChange={e => setFormat({ bitDepth: Number(e.currentTarget.value) as SessionAudioProfile['bitDepth'] })}>
                  <For each={SESSION_BIT_DEPTHS}>{depth => <option value={depth}>{depth === 32 ? '32-bit float' : depth + '-bit PCM'}</option>}</For>
                </select>
              </label>
              <label>Channel handling
                <select class={control} value={profile().channels}
                  onChange={e => setFormat({ channels: e.currentTarget.value as SessionAudioProfile['channels'] })}>
                  <option value="interleaved">Preserve interleaved</option>
                  <option value="split-mono">Split into ordered mono WAVs</option>
                </select>
              </label>
            </fieldset>
            <fieldset disabled={busy()} class="flex flex-col gap-2">
              <label><input type="checkbox" checked={spot()}
                onChange={e => { setSpot(e.currentTarget.checked); setResult(null) }} /> Spot prototype · embed BWF time reference</label>
              <Show when={spot()}>
                <div class="grid grid-cols-2 gap-2">
                  <label>Samples since midnight (session rate)
                    <input class={control} type="number" min="0" step="1" value={reference()}
                      onInput={e => { setReference(e.currentTarget.value); setResult(null) }} />
                  </label>
                  <label>Track note (optional)
                    <input class={control} value={track()} maxLength={120}
                      onInput={e => { setTrack(e.currentTarget.value); setResult(null) }} />
                  </label>
                </div>
                <p>Import the WAV into Pro Tools, then place the clip on the intended track in Spot mode. Select Start and use Original Time Stamp. The track note is recorded in the manifest.</p>
              </Show>
            </fieldset>
            <Button id="protools-prepare" onClick={() => void prepare()} disabled={busy()}>
              {preparing() ? 'Preparing…' : 'Prepare WAV'}
            </Button>
            <Show when={result()}>{transfer => (
              <div class="flex flex-col gap-2 p-3 bg-[#333d48] rounded" id="protools-transfer-ready">
                <strong>Transfer ready · {transfer().files.length} WAV · {transfer().outputFrames} frames</strong>
                <div class="flex flex-wrap items-center gap-3">
                  <button type="button" draggable={true} class="cursor-grab border rounded px-2 py-1"
                    onDragStart={e => { e.preventDefault(); window.api.dragProToolsTransfer(transfer().id) }}>
                    Drag prepared WAVs
                  </button>
                  <Show when={spotAvailable() && transfer().files.length === 1}>
                    <Button onClick={() => void place(transfer().id)} disabled={busy() || attempted() === transfer().id}>
                      {spotting() ? 'Spotting…' : 'Spot to Timeline'}
                    </Button>
                  </Show>
                  <Button onClick={() => void reveal(transfer().id)}>Open transfer folder</Button>
                </div>
              </div>
            )}</Show>
          </div>
        </details>
      </div>
    </Modal>
  )
}
