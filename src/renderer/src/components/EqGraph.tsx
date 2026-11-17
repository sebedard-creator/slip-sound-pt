import { createMemo, createSignal, For, Index, onCleanup, Show } from 'solid-js'
import { eqBandActive, eqWebAudioQ, type EqBand } from '../../../shared/processing'
import { rack, updateRack } from '../processingStore'

const left = 48
const top = 18
const width = 700
const height = 190
const colors = ['#60a5fa', '#fbbf24', '#f472b6']

// A bounded set of Hann-windowed FFTs, averaged as power across all channels.
function spectrum(buffer: AudioBuffer, region: { start: number; end: number } | null): number[] {
  const size = 4096
  const first = Math.max(0, Math.round((region?.start ?? 0) * buffer.sampleRate))
  const last = Math.min(buffer.length, Math.round((region?.end ?? buffer.duration) * buffer.sampleRate))
  if (last <= first) return []
  const power = new Float64Array(size / 2)
  const windows = Math.min(12, Math.max(1, Math.ceil((last - first) / size)))
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel)
    for (let window = 0; window < windows; window++) {
      const offset = first + Math.round(window * Math.max(0, last - first - size) / Math.max(1, windows - 1))
      const real = new Float64Array(size)
      const imag = new Float64Array(size)
      for (let i = 0; i < size; i++) {
        real[i] = offset + i < last ? data[offset + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1))) : 0
      }
      for (let i = 1, j = 0; i < size; i++) {
        let bit = size >> 1
        for (; j & bit; bit >>= 1) j ^= bit
        j ^= bit
        if (i < j) [real[i], real[j]] = [real[j], real[i]]
      }
      for (let length = 2; length <= size; length *= 2) {
        for (let start = 0; start < size; start += length) {
          for (let i = 0; i < length / 2; i++) {
            const angle = -2 * Math.PI * i / length
            const a = start + i
            const b = a + length / 2
            const r = real[b] * Math.cos(angle) - imag[b] * Math.sin(angle)
            const im = real[b] * Math.sin(angle) + imag[b] * Math.cos(angle)
            real[b] = real[a] - r
            imag[b] = imag[a] - im
            real[a] += r
            imag[a] += im
          }
        }
      }
      for (let i = 1; i < power.length; i++) power[i] += real[i] ** 2 + imag[i] ** 2
    }
  }
  const maximum = power.reduce((max, value) => Math.max(max, value), 0)
  if (!maximum) return []
  return Array.from(power, value => Math.max(-72, 10 * Math.log10(Math.max(value / maximum, 1e-12))))
}

export default function EqGraph(props: {
  onAdjusting: (value: boolean) => void
  buffer: AudioBuffer | null
  region: { start: number; end: number } | null
}) {
  const [selected, setSelected] = createSignal(1)
  const [dragging, setDragging] = createSignal(false)
  const rate = () => props.buffer?.sampleRate ?? 48000
  const maximum = () => Math.min(20000, rate() * 0.49)
  const x = (frequency: number) => left + width * Math.log(Math.max(20, frequency) / 20) / Math.log(maximum() / 20)
  const y = (gain: number) => top + height * (18 - gain) / 36
  const frequencies = createMemo(() =>
    Float32Array.from({ length: 280 }, (_, i) => 20 * Math.pow(maximum() / 20, i / 279)))
  const spectrumPath = createMemo(() => {
    const buffer = props.buffer
    if (!buffer) return ''
    const values = spectrum(buffer, props.region)
    if (!values.length) return ''
    return Array.from(frequencies(), (frequency, i) => {
      const bin = Math.min(values.length - 1, Math.max(1, Math.round(frequency * 4096 / buffer.sampleRate)))
      return `${i ? 'L' : 'M'}${x(frequency)},${top + height * -values[bin] / 72}`
    }).join(' ')
  })
  const responseFilters = createMemo(() => {
    const context = new OfflineAudioContext(1, 1, rate())
    return colors.map(() => {
      const filter = context.createBiquadFilter()
      filter.type = 'peaking'
      return filter
    })
  })
  const responsePath = createMemo(() => {
    const response = new Float32Array(frequencies().length).fill(1)
    const magnitude = new Float32Array(response.length)
    const phase = new Float32Array(response.length)
    rack().eq.forEach((band, index) => {
      if (!eqBandActive(band) || band.frequency >= rate() / 2) return
      const filter = responseFilters()[index]
      filter.type = band.filter ?? 'peaking'
      filter.frequency.value = band.frequency
      filter.gain.value = band.gainDb
      filter.Q.value = eqWebAudioQ(band)
      filter.getFrequencyResponse(frequencies(), magnitude, phase)
      for (let i = 0; i < response.length; i++) response[i] *= magnitude[i]
    })
    return Array.from(frequencies(), (frequency, i) =>
      `${i ? 'L' : 'M'}${x(frequency)},${y(Math.max(-18, Math.min(18, 20 * Math.log10(response[i]))))}`).join(' ')
  })
  function change(patch: Partial<EqBand>): void {
    updateRack({ eq: rack().eq.map((band, index) => index === selected() ? { ...band, ...patch } : band) })
  }
  function setAdjustment(active: boolean): void {
    setDragging(active)
    props.onAdjusting(active)
  }

  let activePointer: number | undefined
  let frame: number | undefined
  let pending: { x: number; y: number; svg: SVGSVGElement } | undefined

  function applyMove(): void {
    const point = pending
    pending = undefined
    if (!point) return
    const rect = point.svg.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const px = (point.x - rect.left) * 800 / rect.width
    const py = (point.y - rect.top) * 240 / rect.height
    const fraction = Math.max(0, Math.min(1, (px - left) / width))
    const frequency = 20 * Math.pow(maximum() / 20, fraction)
    const gainDb = Math.max(-18, Math.min(18, 18 - (py - top) * 36 / height))
    const band = rack().eq[selected()]
    if (band.frequency !== frequency || (!band.filter && band.gainDb !== gainDb)) {
      change(band.filter ? { frequency } : { frequency, gainDb })
    }
  }

  function move(event: PointerEvent): void {
    if (event.pointerId !== activePointer) return
    if (!(event.currentTarget instanceof SVGSVGElement)) return
    pending = { x: event.clientX, y: event.clientY, svg: event.currentTarget }
    frame ??= requestAnimationFrame(() => {
      frame = undefined
      applyMove()
    })
  }

  function finish(event: PointerEvent): void {
    if (event.pointerId !== activePointer) return
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    if (event.type === 'pointerup') applyMove()
    pending = undefined
    activePointer = undefined
    setAdjustment(false)
  }

  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  })

  return (
    <div>
      <svg viewBox="0 0 800 240" class="block w-full touch-none bg-[#17191c] rounded"
        aria-label="Parametric EQ frequency graph"
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}>
        <For each={[-18, -12, -6, 0, 6, 12, 18]}>{gain => <>
          <line x1={left} x2={left + width} y1={y(gain)} y2={y(gain)} stroke={gain === 0 ? '#68717b' : '#343941'} />
          <text x={left - 7} y={y(gain) + 4} text-anchor="end" fill="#9ca3af" font-size="11">{gain > 0 ? '+' : ''}{gain}</text>
        </>}</For>
        <For each={[20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter(f => f <= maximum())}>{frequency => <>
          <line x1={x(frequency)} x2={x(frequency)} y1={top} y2={top + height} stroke="#343941" />
          <text x={x(frequency)} y={top + height + 18} text-anchor="middle" fill="#9ca3af" font-size="11">{frequency >= 1000 ? frequency / 1000 + 'k' : frequency}</text>
        </>}</For>
        <text x="10" y="12" fill="#9ca3af" font-size="10">dB</text>
        <text x="775" y="228" fill="#9ca3af" font-size="10">Hz</text>
        <Show when={spectrumPath()}><path d={spectrumPath()} fill="none" stroke="#8491a3" opacity="0.5" stroke-width="1.5" /></Show>
        <path d={responsePath()} fill="none" stroke="#f5a524" stroke-width="2.5" />
        <Index each={rack().eq}>{(band, index) => (
          <circle cx={x(Math.min(maximum(), band().frequency))} cy={y(band().filter ? 0 : band().gainDb)} r={selected() === index ? 8 : 6}
            fill={colors[index]} stroke="#fff" stroke-width={selected() === index ? 2 : 0.5}
            tabindex="0" role="button" aria-label={`EQ band ${index + 1}`}
            style={{ cursor: dragging() ? 'grabbing' : 'grab' }}
            onPointerDown={event => {
              if (activePointer !== undefined || event.button !== 0) return
              activePointer = event.pointerId
              event.preventDefault()
              setSelected(index)
              setAdjustment(true)
              event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId)
            }}
            onDblClick={() => { if (!band().filter) { setSelected(index); change({ gainDb: 0 }) } }}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              setSelected(index)
              if (band().filter && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return
              change(event.key === 'ArrowUp' || event.key === 'ArrowDown'
                ? { gainDb: band().gainDb + (event.key === 'ArrowUp' ? 0.5 : -0.5) }
                : { frequency: band().frequency * (event.key === 'ArrowRight' ? 1.05 : 1 / 1.05) })
            }} />
        )}</Index>
      </svg>
      <div class="flex flex-wrap items-center gap-3 mt-2 text-sm text-[var(--text-muted)]">
        <span>{rack().eq[selected()].filter ? 'Drag to change cutoff frequency' : 'Drag a point · frequency ↔ · gain ↕'}</span>
        <label class="flex items-center gap-2">Band {selected() + 1} Q
          <input aria-label="Selected band Q" type="range" min="0.1" max="18" step="0.1"
            value={rack().eq[selected()].q} onInput={event => change({ q: Number(event.currentTarget.value) })} />
          <span>{rack().eq[selected()].q.toFixed(2)}</span>
        </label>
        <span>Orange · EQ response. Grey · average source spectrum, relative level.</span>
      </div>
    </div>
  )
}
