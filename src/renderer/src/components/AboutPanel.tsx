import { For } from 'solid-js'
import type { JSX } from 'solid-js'
import { ExternalLink } from 'lucide-solid'
import {
  APP_NAME,
  APP_VERSION,
  APP_HOMEPAGE,
  APP_LICENSE,
  APP_MAINTAINER_NAME,
  APP_CONTACT_EMAIL
} from '../../../shared/appInfo'

const technologies = [
  { name: 'Electron', url: 'https://www.electronjs.org/', use: 'Desktop application' },
  { name: 'SolidJS', url: 'https://www.solidjs.com/', use: 'User interface' },
  { name: 'Node.js', url: 'https://nodejs.org/', use: 'Local application runtime' },
  { name: 'SQLite', url: 'https://sqlite.org/', use: 'Library catalogs and indexed search' },
  { name: 'FFmpeg', url: 'https://ffmpeg.org/', use: 'Audio decoding, conversion and processing' },
  { name: 'Signalsmith Stretch', url: 'https://github.com/Signalsmith-Audio/signalsmith-stretch',
    use: 'Pitch-preserving Time Compress/Expand, by Geraint Luff / Signalsmith Audio; WASM bindings by Oleh Khomyk' },
  {
    name: 'Avid Pro Tools scripting',
    url: 'https://developer.avid.com/scripting/',
    use: 'Pro Tools session communication (PTSL)'
  },
  {
    name: 'LAION CLAP',
    url: 'https://github.com/LAION-AI/CLAP',
    use: 'Audio similarity and text-to-audio search model'
  },
  {
    name: 'Xenova CLAP conversion',
    url: 'https://huggingface.co/Xenova/clap-htsat-unfused',
    use: 'Matching quantized ONNX audio and text models'
  },
  {
    name: 'Transformers.js',
    url: 'https://github.com/huggingface/transformers.js',
    use: 'CLAP audio feature extraction and text tokenization'
  },
  {
    name: 'ONNX Runtime',
    url: 'https://onnxruntime.ai/',
    use: 'Local CPU inference and similarity scoring'
  },
  { name: 'Lucide', url: 'https://lucide.dev/', use: 'Interface icons' }
]

function SourceLink(props: { href: string; children: JSX.Element }): JSX.Element {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex max-w-full items-start gap-1 break-words underline decoration-white/30 underline-offset-2 hover:text-white"
    >
      <span class="min-w-0 break-words">{props.children}</span>
      <ExternalLink size={12} class="mt-1 shrink-0" aria-hidden="true" />
    </a>
  )
}

export default function AboutPanel(): JSX.Element {
  return (
    <section
      id="help-about"
      aria-labelledby="help-about-title"
      class="flex min-w-0 flex-col gap-5 text-md text-[var(--text-muted)]"
    >
      <header class="flex flex-col gap-1">
        <h2 id="help-about-title" class="text-lg font-semibold text-[var(--text-main)]">
          {APP_NAME}
        </h2>
        <p id="help-about-version" class="font-mono">
          Version {APP_VERSION}
        </p>
        <p>A sound library manager for audio post-production, with direct Pro Tools spotting.</p>
      </header>
      <section aria-labelledby="help-about-contact-title" class="flex flex-col gap-2">
        <h3 id="help-about-contact-title" class="font-semibold text-[var(--text-main)]">
          Maintainer &amp; contact
        </h3>
        <p id="help-about-maintainer">
          Maintained and adapted for Pro Tools by{' '}
          <strong class="text-[var(--text-main)]">{APP_MAINTAINER_NAME}</strong>.
        </p>
        <p>
          <a
            id="help-about-email"
            href={`mailto:${APP_CONTACT_EMAIL}`}
            target="_blank"
            rel="noopener noreferrer"
            class="select-text break-all underline decoration-white/30 underline-offset-2 hover:text-white"
          >
            {APP_CONTACT_EMAIL}
          </a>
        </p>
        <p>
          <SourceLink href={APP_HOMEPAGE}>Project source code</SourceLink>
        </p>
      </section>
      <section aria-labelledby="help-about-origins-title" class="flex flex-col gap-2">
        <h3 id="help-about-origins-title" class="font-semibold text-[var(--text-main)]">
          Project origins
        </h3>
        <p>{APP_NAME} builds on two earlier open-source projects:</p>
        <ul class="list-disc space-y-2 pl-5">
          <li>
            <SourceLink href="https://github.com/GuillaumeAZ/codex-audit-technique-slip-sound-projet">
              GuillaumeAZ / codex-audit-technique-slip-sound-projet
            </SourceLink>
            <p>The direct parent fork.</p>
          </li>
          <li>
            <SourceLink href="https://github.com/Stuyk/slip-sound">Stuyk / slip-sound</SourceLink>
            <p>The original application, from which the parent project was forked.</p>
          </li>
        </ul>
      </section>
      <section aria-labelledby="help-about-technologies-title" class="flex flex-col gap-2">
        <h3 id="help-about-technologies-title" class="font-semibold text-[var(--text-main)]">
          Primary technologies &amp; models
        </h3>
        <dl class="flex flex-col divide-y divide-[var(--border-color)]">
          <For each={technologies}>
            {(item) => (
              <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-3 py-2">
                <dt>
                  <SourceLink href={item.url}>{item.name}</SourceLink>
                </dt>
                <dd>{item.use}</dd>
              </div>
            )}
          </For>
        </dl>
      </section>
      <section aria-labelledby="help-about-license-title" class="flex flex-col gap-2">
        <h3 id="help-about-license-title" class="font-semibold text-[var(--text-main)]">
          License &amp; credits
        </h3>
        <p>
          <SourceLink href="https://www.gnu.org/licenses/gpl-3.0.html">{APP_LICENSE}</SourceLink>
        </p>
        <p>
          Original authors retain their credits. Third-party components and model files retain their
          respective licenses and notices, including the bundled Similarity Engine and Signalsmith notices.
        </p>
        <p>
          VERB uses stereo impulses. SMALL adapted from Nox_Sound (CC0, Freesound). MED models a corridor.
          LONG is adapted from R1 Nuclear Reactor Hall by Dr Damian T. Murphy, AudioLab, University of York,
          OpenAIR (https://webfiles.york.ac.uk/OPENAIR/IRs/r1-nuclear-reactor-hall/),
          CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Edits include filtering, trimming,
          fades, level adjustment and additional reflections.
        </p>
        <p>
          Internet sounds retain their own creator credits and licenses, shown with each result.
        </p>
      </section>
    </section>
  )
}
