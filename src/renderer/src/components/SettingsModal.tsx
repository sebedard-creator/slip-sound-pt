import { createEffect, createSignal, onCleanup, onMount, Show } from 'solid-js'
import type { JSX } from 'solid-js'
import type { FreesoundStatus } from '../../../shared/freesound'
import { FREESOUND_REDIRECT_URI } from '../../../shared/freesound'
import { APP_HOMEPAGE, APP_NAME, APP_VERSION } from '../../../shared/appInfo'
import SimilaritySettings from './SimilaritySettings'
import WaveformSettings from './WaveformSettings'
import LibraryUpdateSettings from './LibraryUpdateSettings'
import DuplicateSettings from './DuplicateSettings'
import ProToolsSettings from './ProToolsSettings'
import { Modal } from './ui/Modal'
import { Switch } from './ui/Switch'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Settings, KeyRound, ChevronDown, ExternalLink, Copy, Eye, EyeOff, Fingerprint, AudioWaveform, RefreshCw, Plug, CopyCheck, FileAudio } from 'lucide-solid'

export default function SettingsModal(props: { isOpen: boolean; onClose: () => void; initialSection?: 'library' }): JSX.Element {
  const [status, setStatus] = createSignal<FreesoundStatus>()
  const [clientId, setClientId] = createSignal('')
  const [key, setKey] = createSignal('')
  const [responseUrl, setResponseUrl] = createSignal('')
  const [showKey, setShowKey] = createSignal(false)
  const [keysOpen, setKeysOpen] = createSignal(true)
  const [setupOpen, setSetupOpen] = createSignal(true)
  const [section, setSection] = createSignal<'freesound' | 'similarity' | 'waveforms' | 'library' | 'duplicates' | 'protools' | 'integrations'>('freesound')
  createEffect(() => { if (props.isOpen && props.initialSection) setSection(props.initialSection) })
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [message, setMessage] = createSignal('')

  async function refresh(form = false): Promise<void> {
    try {
      const current = await window.api.getFreesoundStatus()
      setStatus(current)
      if (form) { setClientId(current.clientId); setSetupOpen(!current.hasKey) }
    } catch { setError('Settings could not be loaded.') }
  }
  createEffect(() => {
    setKey(''); setResponseUrl(''); setShowKey(false); setError(''); setMessage('')
    if (props.isOpen && section() === 'freesound') void refresh(true)
  })
  onMount(() => onCleanup(window.api.onFreesoundChanged(() => { if (props.isOpen && section() === 'freesound') void refresh() })))

  async function action(work: () => Promise<FreesoundStatus>, success: string): Promise<void> {
    if (busy()) return
    setBusy(true); setError(''); setMessage('')
    try { setStatus(await work()); setKey(''); setResponseUrl(''); setShowKey(false); setMessage(success) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Freesound settings could not be updated.'); await refresh() }
    finally { setBusy(false) }
  }
  function close(): void { setKey(''); setResponseUrl(''); setShowKey(false); props.onClose() }
  const unsavedCredentials = (): boolean => !!key().trim() || clientId().trim() !== (status()?.clientId ?? '')
  const inputClass = 'w-full min-w-0 rounded-[3px] border border-[var(--border-color)] bg-[var(--bg-input)] px-3 py-2 text-[var(--text-main)] select-text focus:outline-none focus:border-[var(--accent-color)] disabled:opacity-50'
  const sectionClass = 'flex min-w-0 flex-col gap-3 rounded-[3px] border border-[var(--border-color)] p-3'

  return <Modal id="settings-modal" isOpen={props.isOpen} onClose={close} title={`${APP_NAME} Settings`} icon={<Settings size={15} />}
    width={section() === 'duplicates' ? '1600px' : '820px'} class={section() === 'duplicates' ? 'h-[92vh]' : ''}
    bodyClass={section() === 'duplicates' ? 'flex min-h-0 flex-1 flex-col overflow-hidden!' : ''} footer={<div class="flex w-full items-center justify-between gap-2">
      <span class="text-sm font-mono text-[var(--text-muted)]">{APP_NAME} {APP_VERSION}</span>
      <Button id="settings-modal-btn-done" onClick={close}>Done</Button>
    </div>}>
    <div id="settings-modal-content" class="flex min-h-0 min-w-0 gap-4 text-md" classList={{ 'flex-1': section() === 'duplicates' }}>
      <nav aria-label="Settings sections" class="w-32 shrink-0 border-r border-[var(--border-color)] pr-3">
        <button id="settings-api-keys" type="button" class="flex w-full items-center gap-1 py-2 text-left font-semibold"
          aria-expanded={keysOpen()} onClick={() => setKeysOpen(value => !value)}>
          <ChevronDown size={12} class={keysOpen() ? '' : '-rotate-90'} /><KeyRound size={14} />API Keys
        </button>
        <Show when={keysOpen()}><button id="settings-api-freesound" type="button" aria-current={section() === 'freesound' ? 'page' : undefined}
          class="ml-3 rounded-[3px] px-2 py-1.5 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'freesound' }}
          onClick={() => { setKeysOpen(true); setSection('freesound') }}>Freesound</button></Show>
        <button id="settings-similarity-menu" type="button" aria-current={section() === 'similarity' ? 'page' : undefined}
          class="mt-3 flex w-full items-start gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'similarity' }}
          onClick={() => setSection('similarity')}><Fingerprint size={14} class="mt-0.5 shrink-0" /><span>Similarity Engine</span></button>
        <button id="settings-waveforms-menu" type="button" aria-current={section() === 'waveforms' ? 'page' : undefined}
          class="mt-1 flex w-full items-center gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'waveforms' }}
          onClick={() => setSection('waveforms')}><AudioWaveform size={14} class="shrink-0" /><span>Waveforms</span></button>
        <button id="settings-library-update-menu" type="button" aria-current={section() === 'library' ? 'page' : undefined}
          class="mt-1 flex w-full items-start gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'library' }}
          onClick={() => setSection('library')}><RefreshCw size={14} class="mt-0.5 shrink-0" /><span>Update Library</span></button>
        <button id="settings-duplicates-menu" type="button" aria-current={section() === 'duplicates' ? 'page' : undefined}
          class="mt-1 flex w-full items-start gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'duplicates' }}
          onClick={() => setSection('duplicates')}><CopyCheck size={14} class="mt-0.5 shrink-0" /><span>Duplicate Finder</span></button>
        <button id="settings-integrations-menu" type="button" aria-current={section() === 'integrations' ? 'page' : undefined}
          class="mt-1 flex w-full items-start gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'integrations' }}
          onClick={() => setSection('integrations')}><Plug size={14} class="mt-0.5 shrink-0" /><span>External Integrations</span></button>
        <button id="settings-protools-menu" type="button" aria-current={section() === 'protools' ? 'page' : undefined}
          class="mt-1 flex w-full items-center gap-1 rounded-[3px] px-2 py-2 text-left" classList={{ 'bg-[var(--bg-surface-active)]': section() === 'protools' }}
          onClick={() => setSection('protools')}><FileAudio size={14} class="shrink-0" /><span>Pro Tools</span></button>
      </nav>
      <div class="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
        <Show when={section() === 'freesound'}>
        <section id="settings-section-freesound" aria-labelledby="settings-freesound-title" class="flex min-w-0 flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h3 id="settings-freesound-title" class="font-semibold">API Keys / Freesound</h3>
            <span id="settings-freesound-mode-status" role="status" class="rounded-[3px] bg-[var(--bg-surface-active)] px-2 py-1 text-sm">
              {status()?.connected ? 'Original files enabled' : status()?.keyValidated ? 'Search & HQ previews enabled' : 'Setup required'}
            </span>
          </div>
          <Show when={status() && !status()!.secureStorage}>
            <p role="alert" class="text-sm text-amber-200">Secure key storage is unavailable. Unlock the system keychain before saving credentials.</p>
          </Show>
          <details id="settings-freesound-website-setup" class="rounded-[3px] border border-[var(--border-color)] p-3"
            open={setupOpen()} onToggle={event => setSetupOpen(event.currentTarget.open)}>
            <summary class="cursor-pointer font-semibold">1. Freesound website setup · URL &amp; Callback URL</summary>
            <div class="mt-3 flex min-w-0 flex-col gap-3">
              <p class="text-sm text-[var(--text-muted)]">Create or edit an API application for {APP_NAME} on freesound.org.</p>
              <button id="settings-freesound-create-key" type="button" class="inline-flex self-start items-center gap-1 underline"
                onClick={() => { void window.api.openFreesoundKeysPage().catch(() => setError('The Freesound credentials page could not be opened.')) }}>
                Open Freesound API Credentials <ExternalLink size={12} />
              </button>
              <label class="flex flex-col gap-1 text-sm"><span>URL — application website</span>
                <div class="flex min-w-0 items-center gap-1">
                  <input id="settings-freesound-application-url" class={`${inputClass} text-sm`} readonly value={APP_HOMEPAGE} />
                  <IconButton id="settings-freesound-copy-application-url" tooltip="Copy URL for Freesound" aria-label="Copy application URL"
                    onClick={() => window.api.writeClipboardText(APP_HOMEPAGE)}><Copy size={13} /></IconButton>
                </div>
              </label>
              <label class="flex flex-col gap-1 text-sm"><span>Callback URL — authorization return address</span>
                <div class="flex min-w-0 items-center gap-1">
                  <input id="settings-freesound-redirect" class={`${inputClass} text-sm`} readonly value={FREESOUND_REDIRECT_URI} aria-describedby="settings-freesound-callback-help" />
                  <IconButton id="settings-freesound-copy-redirect" tooltip="Copy Callback URL for Freesound" aria-label="Copy Callback URL"
                    onClick={() => window.api.writeClipboardText(FREESOUND_REDIRECT_URI)}><Copy size={13} /></IconButton>
                </div>
              </label>
              <p id="settings-freesound-callback-help" class="text-sm text-[var(--text-muted)]">Copy these values into the matching fields on Freesound, then save on their website. Callback URL must match exactly, including its final /. These read-only fields do not update Freesound.</p>
            </div>
          </details>
          <section aria-labelledby="settings-freesound-key-title" class={sectionClass}>
            <h4 id="settings-freesound-key-title" class="font-semibold">2. Save the API key in {APP_NAME}</h4>
            <p class="text-sm text-[var(--text-muted)]">Paste both values from the same Freesound application. This enables search and HQ previews. Credentials are encrypted on this computer.</p>
            <label class="flex flex-col gap-1"><span>Client ID</span>
              <input id="settings-freesound-client-id" class={inputClass} value={clientId()} maxLength={128} autocomplete="off" spellcheck={false}
                placeholder="Client ID from Freesound"
                disabled={busy()} onInput={event => setClientId(event.currentTarget.value)} />
            </label>
            <label class="flex flex-col gap-1"><span>API key / Client secret</span>
              <div class="flex min-w-0 items-center gap-1">
                <input id="settings-freesound-key" type={showKey() ? 'text' : 'password'} class={inputClass} value={key()} maxLength={4096}
                  autocomplete="off" spellcheck={false} disabled={busy()} placeholder={status()?.hasKey ? 'Key saved · leave blank to keep it' : 'API key / Client secret from Freesound'}
                  onInput={event => { setKey(event.currentTarget.value); setError(''); setMessage('') }} />
                <IconButton id="settings-freesound-reveal-key" tooltip={showKey() ? 'Hide entered key' : 'Show entered key'} onClick={() => setShowKey(value => !value)}>
                  {showKey() ? <EyeOff size={14} /> : <Eye size={14} />}
                </IconButton>
              </div>
            </label>
            <div class="flex flex-wrap items-center gap-2">
              <Button id="settings-freesound-validate" variant="primary" disabled={busy() || !status()?.secureStorage || !clientId().trim() || (!key().trim() && !status()?.hasKey)}
                onClick={() => void action(() => window.api.validateFreesoundKey(clientId().trim(), key().trim()), 'API key validated and saved. Freesound is available in Internet Search.')}>
                {busy() ? 'Working…' : key().trim() || !status()?.hasKey ? 'Validate & Save' : 'Validate saved key'}
              </Button>
              <Show when={status()?.hasKey}><Button id="settings-freesound-remove" disabled={busy()} class="text-red-300!"
                onClick={() => void action(() => window.api.removeFreesoundCredentials(), 'Saved Freesound credentials removed. Cached and session audio are retained.')}>Remove saved credentials</Button></Show>
            </div>
            <p id="settings-freesound-key-status" class="text-sm text-[var(--text-muted)]">
              {status()?.keyValidated ? 'API key saved and validated · Search & HQ previews ready' : status()?.hasKey ? 'Saved API key needs validation' : 'No API key saved'}
              {status()?.validatedAt ? ` · ${new Date(status()!.validatedAt!).toLocaleString()}` : ''}
            </p>
          </section>
          <section aria-labelledby="settings-freesound-originals-title" class={sectionClass}>
            <h4 id="settings-freesound-originals-title" class="font-semibold">3. Connect your account for original files <span class="font-normal text-[var(--text-muted)]">(optional)</span></h4>
            <p id="settings-freesound-account-status" class="text-sm text-[var(--text-muted)]">
              {status()?.connected ? `Connected as ${status()!.username} · Original files` : status()?.keyValidated ? 'Not connected · HQ previews only' : 'Save and validate the API key in step 2 first.'}
            </p>
            <Show when={!status()?.connected && !status()?.connecting}>
              <p class="text-sm text-[var(--text-muted)]">To download original WAV/AIFF/FLAC files, check the Callback URL in step 1, then connect below and authorize {APP_NAME} in your browser.</p>
            </Show>
            <div class="flex flex-wrap gap-2">
              <Button id="settings-freesound-connect" disabled={busy() || !status()?.keyValidated || !status()?.secureStorage || unsavedCredentials()}
                onClick={() => void action(() => window.api.connectFreesound(), 'Authorize in the browser, then paste the complete final browser address below.')}>
                {status()?.connected ? 'Reconnect in browser' : 'Connect in browser'}
              </Button>
              <Show when={status()?.connected}><Button id="settings-freesound-disconnect" disabled={busy()}
                onClick={() => void action(() => window.api.disconnectFreesound(), 'Account disconnected. Search and preview audio remain available.')}>Disconnect</Button></Show>
            </div>
            <Show when={status()?.keyValidated && unsavedCredentials()}><p class="text-sm text-[var(--text-muted)]">Validate &amp; Save credential changes before connecting.</p></Show>
            <Show when={status()?.connecting}>
              <ol class="list-decimal space-y-1 pl-5 text-sm text-[var(--text-muted)]">
                <li>In your browser, sign in to Freesound and choose <strong class="text-[var(--text-main)]">Authorize</strong>.</li>
                <li>After authorization, copy the <strong class="text-[var(--text-main)]">entire address bar</strong>. Include both <code>code=</code> and <code>state=</code>.</li>
                <li>Paste that address below, then choose <strong class="text-[var(--text-main)]">Finish connection</strong>.</li>
              </ol>
              <label class="flex flex-col gap-1"><span>Paste the complete browser URL after authorization</span>
                <input id="settings-freesound-response-url" class={inputClass} type="password" value={responseUrl()} maxlength={8192} autocomplete="off" spellcheck={false}
                  disabled={busy()} placeholder="Full URL with code and state" aria-describedby="settings-freesound-response-help"
                  onInput={event => setResponseUrl(event.currentTarget.value)} />
              </label>
              <div class="flex gap-2">
                <Button id="settings-freesound-finish" variant="primary" disabled={busy() || !responseUrl().trim() || unsavedCredentials()}
                  onClick={() => void action(() => window.api.finishFreesoundConnection(responseUrl().trim()), 'Freesound connected. New searches now retrieve original files.')}>Finish connection</Button>
                <Button id="settings-freesound-cancel-connect" disabled={busy()} onClick={() => {
                  void action(async () => { await window.api.cancelFreesoundConnection(); return window.api.getFreesoundStatus() }, 'Connection canceled.')
                }}>Cancel connection</Button>
              </div>
              <p id="settings-freesound-response-help" class="text-sm text-[var(--text-muted)]">Paste the URL from this connection attempt, rather than the authorization code alone. After connecting, run a new search to load originals.</p>
            </Show>
          </section>
          <Show when={error() || status()?.error}><p role="alert" class="break-words text-sm text-red-300">{error() || status()?.error}</p></Show>
          <Show when={message()}><p role="status" class="text-sm text-[var(--text-muted)]">{message()}</p></Show>
        </section>
        </Show>
        <Show when={props.isOpen && section() === 'similarity'}><SimilaritySettings /></Show>
        <Show when={props.isOpen && section() === 'waveforms'}><WaveformSettings /></Show>
        <Show when={props.isOpen && section() === 'library'}><LibraryUpdateSettings /></Show>
        <Show when={props.isOpen && section() === 'duplicates'}><DuplicateSettings /></Show>
        <Show when={props.isOpen && section() === 'protools'}><ProToolsSettings /></Show>
        <Show when={props.isOpen && section() === 'integrations'}>
          <section id="settings-section-integrations" aria-labelledby="settings-integrations-title" class="flex min-w-0 flex-col gap-4">
            <h3 id="settings-integrations-title" class="font-semibold">External Integrations</h3>
            <p class="text-sm text-[var(--text-muted)]">Connections for compatible AI assistants and external tools through the Model Context Protocol (MCP).</p>
            <section id="settings-section-mcp" aria-labelledby="settings-mcp-title" class="flex items-center justify-between gap-3 rounded border border-[var(--border-color)] p-3">
              <div><h4 id="settings-mcp-title" class="font-semibold">MCP Server</h4><p id="settings-mcp-status" role="status" class="text-sm text-[var(--text-muted)]">Temporarily disabled in this build.</p></div>
              <Switch id="settings-toggle-mcp" label={<span class="sr-only">Enable MCP Server</span>} checked={false} disabled onChange={() => {}} />
            </section>
          </section>
        </Show>
      </div>
    </div>
  </Modal>
}
