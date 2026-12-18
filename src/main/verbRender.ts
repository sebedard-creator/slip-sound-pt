// Uniform partitioned overlap-add. Keep only one IR-length of history per
// channel, independent of the source duration. Complex bins are interleaved.
const block = 4096
const size = block * 2
const cos = Float64Array.from({ length: block }, (_, i) => Math.cos(i * Math.PI / block))
const sin = Float64Array.from({ length: block }, (_, i) => Math.sin(i * Math.PI / block))

function fft(data: Float64Array, inverse = false): void {
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const a = i * 2, b = j * 2, re = data[a], im = data[a+1]
      data[a] = data[b]; data[a+1] = data[b+1]
      data[b] = re; data[b+1] = im
    }
  }
  for (let half = 1; half < size; half *= 2) {
    for (let start = 0; start < size; start += 2 * half) {
      for (let j = 0; j < half; j++) {
        const k = j * block / half, a = 2 * (start+j), b = a + 2*half
        const c = cos[k], s = inverse ? sin[k] : -sin[k]
        const x = data[b]*c - data[b+1]*s, y = data[b]*s + data[b+1]*c
        data[b] = data[a]-x; data[b+1] = data[a+1]-y
        data[a] += x; data[a+1] += y
      }
    }
  }
}

function spectrum(samples: Float32Array): Float64Array {
  const data = new Float64Array(size*2)
  for (let i = 0; i < samples.length; i++) data[i*2] = samples[i]
  fft(data)
  return data
}

export class VerbRender {
  private readonly filters: Float64Array[][]
  private readonly history: Float64Array[][]
  private readonly overlap: Float64Array[]
  private readonly pending: Float32Array[]
  private readonly tail: number
  private used = 0
  private position = 0
  private readonly sum = new Float64Array(size*2)

  constructor(ir: Float32Array[], channels: number) {
    this.tail = ir[0].length - 1
    this.filters = ir.map(side => Array.from({length: Math.ceil(side.length / block)},
      (_, i) => spectrum(side.subarray(i*block, (i+1)*block))))
    this.pending = Array.from({length: channels}, () => new Float32Array(block))
    this.overlap = this.pending.map(() => new Float64Array(block))
    this.history = this.pending.map(() => [])
  }

  private render(frames: number, silent = false): Float32Array[] {
    const count = this.filters[0].length
    const output = this.pending.map((dry, channel) => {
      const history = this.history[channel], filters = this.filters[channel % this.filters.length]
      const sum = this.sum
      sum.fill(0)
      if (!silent) history[this.position % count] = spectrum(dry)
      else delete history[this.position % count]
      for (let i = 0; i < count; i++) {
        const x = history[(this.position + count - i) % count], h = filters[i]
        if (!x) continue
        for (let k = 0; k < sum.length; k += 2) {
          sum[k] += x[k]*h[k] - x[k+1]*h[k+1]
          sum[k+1] += x[k]*h[k+1] + x[k+1]*h[k]
        }
      }
      fft(sum, true)
      const result = new Float32Array(frames), carry = this.overlap[channel]
      for (let i = 0; i < frames; i++) {
        result[i] = dry[i] + carry[i] + sum[2*i]/size
        carry[i] = sum[2*(block+i)]/size
      }
      dry.fill(0)
      return result
    })
    this.position++
    this.used = 0
    return output
  }

  async push(input: Float32Array[], frames: number, write: (data: Float32Array[]) => Promise<void>): Promise<void> {
    for (let offset = 0; offset < frames;) {
      const n = Math.min(block - this.used, frames - offset)
      input.forEach((ch, i) => this.pending[i].set(ch.subarray(offset, offset+n), this.used))
      this.used += n
      offset += n
      if (this.used === block) await write(this.render(block))
    }
  }

  async finish(write: (data: Float32Array[]) => Promise<void>): Promise<void> {
    for (let left = this.used + this.tail; left > 0; left -= block)
      await write(this.render(Math.min(block, left), !this.used))
  }
}
