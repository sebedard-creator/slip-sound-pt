import { createSignal, onCleanup, onMount } from 'solid-js'
import type { JSX } from 'solid-js'
import { Button } from './ui/Button'
import { Switch } from './ui/Switch'

export default function ProToolsSettings(): JSX.Element {
  const [enabled, setEnabled] = createSignal<boolean>()
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  let active = true
  onCleanup(() => { active = false })

  async function load(): Promise<void> {
    setError('')
    try {
      const value = await window.api.getProToolsAsciiFilenames()
      if (active) setEnabled(value)
    } catch (cause) {
      if (active) setError(cause instanceof Error ? cause.message : 'Pro Tools settings could not be loaded.')
    }
  }
  onMount(() => { void load() })

  async function save(value: boolean): Promise<void> {
    if (saving() || enabled() === undefined) return
    setSaving(true); setError('')
    try {
      const saved = await window.api.setProToolsAsciiFilenames(value)
      if (active) setEnabled(saved)
    } catch (cause) {
      if (active) setError(cause instanceof Error ? cause.message : 'The filename setting could not be saved.')
    } finally {
      if (active) setSaving(false)
    }
  }

  return <section id="settings-section-protools" aria-labelledby="settings-protools-title" class="flex min-w-0 flex-col gap-3">
    <h3 id="settings-protools-title" class="font-semibold">Pro Tools</h3>
    <Switch id="settings-protools-ascii-filenames" label="Simplify filenames when spotting"
      checked={enabled() === true} disabled={enabled() === undefined || saving()} onChange={value => void save(value)} />
    <p class="text-sm text-[var(--text-muted)]">
      Replace accents with plain letters (é / è → e, ï → i, à → a). Other symbols, including
      @ # % * ? ! and parentheses, become underscores. Names keep only A–Z, a–z, 0–9, spaces,
      hyphens and underscores, plus the required processing/channel suffixes and extension.
    </p>
    <p class="text-sm text-[var(--text-muted)]">
      Applies to future Local and Internet spots, including macros and multiple selections.
      Source filenames and metadata stay unchanged. Smart Transfer retains stable media UIDs
      and reuses verified media with matching filenames. Off by default; remembered after restart.
    </p>
    {enabled() === undefined && !error() && <p role="status" class="text-sm text-[var(--text-muted)]">Loading…</p>}
    {saving() && <p role="status" class="text-sm text-[var(--text-muted)]">Saving…</p>}
    {error() && <p role="alert" class="text-sm text-red-300">{error()}</p>}
    {error() && enabled() === undefined && <Button size="xs" onClick={() => void load()}>Retry</Button>}
  </section>
}
