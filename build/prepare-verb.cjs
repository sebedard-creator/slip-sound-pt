// Run with node build/prepare-verb.cjs <directory with small.ogg and long.wav>.
// See src/shared/verbIR/NOTICE.md for the source recordings and licences.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
// Image sources in a 2.15 x 2.8 x 24 m corridor. The two receivers are
// 18 cm apart. Exclude the direct path because the player adds it separately.
function corridor(frames) {
  const out = new Float32Array(frames * 2)
  const mirror = (n, size, x) => n * size + (n % 2 ? size - x : x)
  for (let c = 0; c < 2; c++) {
    const direct = Math.hypot(.19 + .18*c, .14, 1.7)
    for (let x = -28; x <= 28; x++) for (let y = -22; y <= 22; y++) {
      for (let z = -3; z <= 3; z++) {
        if (!x && !y && !z) continue
        const dx = mirror(x, 2.15, .81) - (1 + .18*c)
        const distance = Math.hypot(dx, mirror(y, 2.8, 1.36) - 1.5, mirror(z, 24, 8) - 9.7)
        const time = (distance - direct) / 343
        if (time > .185) continue
        const side = (c ? 1 : -1) * dx / distance
        const amplitude = (1 + .52*side) * .94**Math.abs(x) * .90**Math.abs(y) *
          .84**Math.abs(z) * Math.min(1, (.185-time)/.06) / distance
        const pos = time * 48000
        const i = Math.floor(pos)
        out[2*i+c] += amplitude * (1 - (pos-i))
        out[2*i+2+c] += amplitude * (pos-i)
      }
    }
    // A diffuse, progressively darker field replaces individual late reflections.
    let seed = 71237 + c, low = 0
    for (let i = 0; i < frames; i++) {
      const t = i / 48000
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      const noise = seed / 2147483648 - 1
      low += .36 * (noise - low)
      const blend = Math.min(1, Math.max(0, (t-.012)/.045))
      out[2*i+c] += .042 * blend * (low * Math.exp(-4.5*t) + (noise-low) * .48 * Math.exp(-7*t))
    }
  }
  return Buffer.from(out.buffer)
}

for (const [name, start, duration] of [
  ['small', .048, .65], ['med', 0, 1.8], ['long', .045, 9]
]) {
  const frames = Math.round(duration * 48000)
  const synthetic = name === 'med'
  const file = path.join(process.argv[2], name + (name === 'long' ? '.wav' : '.ogg'))
  const args = synthetic ? ['-f','f32le','-ar','48000','-ac','2','-i','-'] : ['-i',file]
  const raw = execFileSync(require('ffmpeg-static'), ['-v','error',...args,'-af','highpass=f=75,highshelf=f=3200:g=3','-ar','48000','-ac','2','-f','f32le','-'],
    {input: synthetic ? corridor(frames) : undefined, maxBuffer: 16000000})
  const input = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4)
  const out = new Float32Array(frames * 2)
  let peak = 0
  for (let i = 0; i < frames; i++) {
    const attack = synthetic ? 1 : Math.max(0, Math.min(1, (i - 144) / 144))
    const fade = attack * Math.min(1, (frames - 1 - i) / (frames * .12))
    const seconds = i / 48000
    const envelope = name === 'long'
      ? 10 ** ((3 * Math.min(seconds, 4) - 10 * Math.max(0, seconds - 5)) / 20) : 1
    for (let c = 0; c < 2; c++) out[2*i+c] = (input[2*(Math.round(start*48000)+i)+c] || 0) * fade * envelope
    peak = Math.max(peak, Math.abs(out[2*i]), Math.abs(out[2*i+1]))
  }
  if (!(peak > 0)) throw Error(name)
  const bytes = Buffer.alloc(out.length*3)
  out.forEach((x,i) => bytes.writeIntLE(Math.round(x/peak*8388607),i*3,3))
  fs.writeFileSync('src/shared/verbIR/'+name+'.txt',bytes.toString('base64'))
}
