import { createSignal, For, Show } from 'solid-js'
import type { RecentEntry } from '../../../../preload'
import { PROJECT_SAMPLE_RATES, type ProjectList, type ProjectSettings, type SoundProject } from '../../../../shared/projects'
import { presets } from '../../processingStore'
import { Button } from '../ui/Button'
import { Modal } from '../ui/Modal'

const field = 'bg-[#333d48] border border-[#616f7e] rounded px-2 py-1 w-full'

export function Projects(props: {
  state: ProjectList
  busy: boolean
  onOpen: (project: SoundProject) => void
  onNew: () => void
  onEdit: (project: SoundProject) => void
}) {
  const latest = () => props.state.projects.find(project => project.id === props.state.lastId)
  return (
    <section class="w-full max-w-3xl mx-auto px-6 pt-10 flex flex-col gap-4">
      <div class="flex items-center justify-between gap-3">
        <h1 class="text-3xl tracking-tight font-semibold">Projects</h1>
        <Button id="project-new" variant="primary" onClick={props.onNew} disabled={props.busy}>New Project</Button>
      </div>
      <Show when={latest()}>
        {project => (
          <button type="button" id="project-resume" disabled={props.busy}
            class="studio-resume text-left rounded-xl p-5"
            onClick={() => props.onOpen(project())}>
            <span class="block text-lg font-semibold">Resume {project().name}</span>
            <span class="block truncate text-[var(--text-muted)]" title={project().destination}>
              {project().destination || 'Choose destination when exporting'}
            </span>
          </button>
        )}
      </Show>
      <For each={props.state.projects}>
        {project => (
          <div class="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-color)] bg-[var(--bg-panel)] px-4 py-3">
            <div class="min-w-0">
              <div class="font-medium truncate">{project.name}</div>
              <div class="truncate text-[var(--text-muted)]" title={project.catalog}>{project.catalog}</div>
            </div>
            <div class="flex shrink-0 gap-2">
              <Button size="sm" disabled={props.busy} onClick={() => props.onOpen(project)}>Open</Button>
              <Button size="sm" disabled={props.busy} onClick={() => props.onEdit(project)}>Edit</Button>
            </div>
          </div>
        )}
      </For>
    </section>
  )
}

export function ProjectEditor(props: {
  project: SoundProject | null
  catalog: string
  recent: RecentEntry[]
  busy: boolean
  onClose: () => void
  onSave: (settings: ProjectSettings) => void
}) {
  const [draft, setDraft] = createSignal<ProjectSettings>(props.project ?? {
    name: '', catalog: props.catalog, destination: '', format: 'wav', sampleRate: 48000,
    bitDepth: 24, presetId: '', sessionPath: ''
  })
  const [error, setError] = createSignal('')
  const [picking, setPicking] = createSignal(false)
  const update = (patch: Partial<ProjectSettings>) => setDraft(current => ({ ...current, ...patch }))
  const catalogs = () => [...new Set([draft().catalog, ...props.recent.map(entry => entry.folder)].filter(Boolean))]

  async function pick(key: 'catalog' | 'destination' | 'sessionPath'): Promise<void> {
    setPicking(true)
    setError('')
    try {
      const path = key === 'sessionPath'
        ? await window.api.pickProjectSession()
        : await window.api.pickProjectFolder(key === 'destination')
      if (path) update({ [key]: path })
    } catch (failure) {
      setError(String(failure))
    } finally {
      setPicking(false)
    }
  }

  const blocked = () => props.busy || picking()
  return (
    <Modal id="project-editor" title={props.project ? 'Edit Project' : 'New Project'} isOpen
      onClose={() => { if (!blocked()) props.onClose() }}>
      <form class="flex flex-col gap-3" onSubmit={event => {
        event.preventDefault()
        if (!blocked() && draft().name.trim() && draft().catalog) props.onSave(draft())
      }}>
        <label>Project name
          <input class={field} required value={draft().name} onInput={e => update({ name: e.currentTarget.value })} />
        </label>
        <div class="flex items-end gap-2">
          <label class="min-w-0 flex-1">Sound library
            <select class={field} value={draft().catalog} onChange={e => update({ catalog: e.currentTarget.value })}>
              <option value="">Choose a catalog</option>
              <For each={catalogs()}>{catalog => <option value={catalog}>{catalog}</option>}</For>
            </select>
          </label>
          <Button type="button" size="sm" disabled={blocked()} onClick={() => void pick('catalog')}>Browse…</Button>
        </div>
        <div>
          <div>Export destination</div>
          <div class="flex gap-2 items-center">
            <span class="flex-1 truncate text-[var(--text-muted)]" title={draft().destination}>{draft().destination || 'Choose when exporting'}</span>
            <Button type="button" size="sm" disabled={blocked()} onClick={() => void pick('destination')}>Choose…</Button>
            <Show when={draft().destination}>
              <Button type="button" size="sm" disabled={blocked()} onClick={() => update({ destination: '' })}>Clear</Button>
            </Show>
          </div>
        </div>
        <div class="grid grid-cols-3 gap-2">
          <label>Export format
            <select class={field} value={draft().format} onChange={e => update({ format: e.currentTarget.value === 'ogg' ? 'ogg' : 'wav' })}>
              <option value="wav">WAV</option><option value="ogg">OGG</option>
            </select>
          </label>
          <label>Sample rate
            <select class={field} value={draft().sampleRate} onChange={e => update({ sampleRate: Number(e.currentTarget.value) })}>
              <For each={PROJECT_SAMPLE_RATES}>{rate => <option value={rate}>{rate / 1000} kHz</option>}</For>
            </select>
          </label>
          <label>WAV bit depth
            <select class={field} value={draft().bitDepth} onChange={e => update({ bitDepth: Number(e.currentTarget.value) as ProjectSettings['bitDepth'] })}>
              <option value={16}>16-bit PCM</option><option value={24}>24-bit PCM</option><option value={32}>32-bit float</option>
            </select>
          </label>
        </div>
        <label>Starting effects preset
          <select class={field} value={draft().presetId} onChange={e => update({ presetId: e.currentTarget.value })}>
            <option value="">None</option>
            <For each={presets()}>{preset => <option value={preset.id}>{preset.name}</option>}</For>
          </select>
        </label>
        <div>
          <div>Pro Tools session <span class="text-[var(--text-muted)]">(optional)</span></div>
          <div class="flex gap-2 items-center">
            <span class="flex-1 truncate text-[var(--text-muted)]" title={draft().sessionPath}>{draft().sessionPath || 'Any open session'}</span>
            <Button type="button" size="sm" disabled={blocked()} onClick={() => void pick('sessionPath')}>Choose…</Button>
            <Show when={draft().sessionPath}>
              <Button type="button" size="sm" disabled={blocked()} onClick={() => update({ sessionPath: '' })}>Clear</Button>
            </Show>
          </div>
        </div>
        <Show when={error()}><p role="alert" class="text-red-300">{error()}</p></Show>
        <Button type="submit" variant="primary" disabled={blocked() || !draft().name.trim() || !draft().catalog}>
          {props.busy ? 'Opening…' : 'Save & Open'}
        </Button>
      </form>
    </Modal>
  )
}
