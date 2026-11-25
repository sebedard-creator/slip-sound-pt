import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import type { WebSound, WebSoundSource } from '../../../shared/webSounds'
import { Button } from './ui/Button'

export default function WebSoundSearch(props: { active: boolean }) {
  const [query, setQuery] = createSignal('')
  const [source, setSource] = createSignal<WebSoundSource>('openverse')
  const [includeBy, setIncludeBy] = createSignal(false)
  const [sounds, setSounds] = createSignal<WebSound[]>([])
  const [nextPage, setNextPage] = createSignal<number | null>(null)
  const [searched, setSearched] = createSignal(false)
  const [pending, setPending] = createSignal(false)
  const [error, setError] = createSignal('')

  const [playing, setPlaying] = createSignal<string | null>(null)
  let preview: HTMLAudioElement | undefined

  function stopPreview(): void {
    const audio = preview
    preview = undefined
    if (audio) {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    }
    setPlaying(null)
  }

  createEffect(() => {
    if (!props.active) stopPreview()
  })
  onCleanup(stopPreview)

  function togglePreview(sound: WebSound): void {
    const wasPlaying = playing() === sound.id
    stopPreview()
    if (wasPlaying || !sound.previewUrl) return
    setError('')
    const audio = new Audio(sound.previewUrl)
    preview = audio
    setPlaying(sound.id)
    const failed = (): void => {
      if (preview !== audio) return
      stopPreview()
      setError('Preview unavailable. Try opening the source page.')
    }
    audio.onended = () => { if (preview === audio) stopPreview() }
    audio.onerror = failed
    void audio.play().catch(failed)
  }

  function resetResults(): void {
    stopPreview()
    setSounds([])
    setNextPage(null)
    setSearched(false)
    setError('')
  }

  async function search(page: number): Promise<void> {
    if (!query().trim() || pending()) return
    if (page === 1) resetResults()
    setError('')
    setPending(true)
    try {
      const result = await window.api.searchWebSounds(source(), query().trim(), includeBy(), page)
      setSounds(previous => [...previous, ...result.sounds.filter(sound => !previous.some(item => item.id === sound.id))])
      setNextPage(result.nextPage)
      setSearched(true)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPending(false)
    }
  }

  return (
    <section aria-label="Internet" class="flex flex-1 min-h-0 flex-col gap-3 p-4 overflow-auto">
      <form class="flex flex-wrap items-center gap-3" onSubmit={event => {
        event.preventDefault()
        void search(1)
      }}>
        <input id="web-sound-query" aria-label="Search web sounds" placeholder="Search web sounds…" maxLength={200}
          class="flex-1 min-w-52 rounded bg-[var(--bg-input)] px-3 py-2" value={query()} disabled={pending()}
          onInput={event => { setQuery(event.currentTarget.value); resetResults() }} />
        <select aria-label="Web sound source" class="rounded bg-[var(--bg-input)] px-2 py-2"
          value={source()} disabled={pending()} onChange={event => {
            setSource(event.currentTarget.value as WebSoundSource)
            resetResults()
          }}>
          <option value="openverse">Openverse</option>
          <option value="commons">Wikimedia Commons</option>
        </select>
        <label class="flex items-center gap-2">
          <input type="checkbox" checked={includeBy()} disabled={pending()} onChange={event => {
            setIncludeBy(event.currentTarget.checked)
            resetResults()
          }} />
          Include CC BY
        </label>
        <Button type="submit" variant="primary" disabled={pending() || !query().trim()}>
          {pending() ? 'Searching…' : 'Search'}
        </Button>
      </form>
      <p class="text-[var(--text-muted)]">CC0 by default. CC BY requires attribution. Preview available sounds here. Open the source page to download.</p>
      <Show when={error()}><p role="alert" class="text-red-300">{error()}</p></Show>
      <Show when={searched() && !sounds().length && !pending()}>
        <p>No sounds with the selected licenses on the pages searched.</p>
      </Show>
      <ul class="divide-y divide-[var(--border-control)]">
        <For each={sounds()}>{sound => (
          <li class="flex items-center justify-between gap-3 py-2">
            <div class="min-w-0">
              <div class="break-words">{sound.title}</div>
              <div class="text-sm text-[var(--text-muted)]">{sound.source} · {sound.license}</div>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <Show when={sound.previewUrl}>
                <Button onClick={() => togglePreview(sound)} aria-pressed={playing() === sound.id}>
                  {playing() === sound.id ? 'Stop' : 'Preview'}
                </Button>
              </Show>
              <Button onClick={() => void window.api.openWebSound(sound.page).catch(failure => setError(String(failure)))}>
                Open source
              </Button>
            </div>
          </li>
        )}</For>
      </ul>
      <Show when={nextPage()}>{page => (
        <div><Button disabled={pending()} onClick={() => void search(page())}>More results</Button></div>
      )}</Show>
    </section>
  )
}
