import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ProToolsBridge } from './proToolsBridge'
import type { ProToolsProgressUpdate } from '../shared/proTools'

let folder: string
let bridge: ProToolsBridge
const fixture = `
const {createInterface} = require('node:readline');
const {existsSync, appendFileSync} = require('node:fs');
const lines = createInterface({input:process.stdin});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for await (const line of lines) {
    const {id,args} = JSON.parse(line);
    if (args[0] === 'exit') process.exit(7);
    if (args[0] === 'malformed') { process.stdout.write('bad json\\n'); continue; }
    process.stderr.write('SLIP_SOUND_PROGRESS ' + JSON.stringify({requestId:id-1,phase:'place',message:'stale'}) + '\\n');
    process.stderr.write('SLIP_SOUND_PROGRESS ' + JSON.stringify({requestId:id,phase:'place',message:'current'}) + '\\n');
    if (args[1] === 'gate') {
      appendFileSync(args[2] + '.started', String(id));
      const end = Date.now() + 2000;
      while (!existsSync(args[2]) && Date.now() < end) await sleep(5);
    }
    process.stdout.write(JSON.stringify({id,result:{message:JSON.stringify({pid:process.pid,id,args})}}) + '\\n');
  }
})();
`

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'slip-bridge-'))
  const helper = join(folder, 'helper.cjs')
  await writeFile(helper, fixture)
  bridge = new ProToolsBridge(process.execPath, helper)
})
afterEach(async () => {
  bridge.close()
  // Release any gate left behind by a failed assertion before removing its directory.
  await writeFile(join(folder, 'gate'), '')
  await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 20 })
})

function result(reply: Awaited<ReturnType<ProToolsBridge['call']>>): { pid: number; id: number; args: string[] } {
  return JSON.parse(reply.message!)
}

it('reuses one process, serializes calls and routes progress only to the matching request', async () => {
  const updates: ProToolsProgressUpdate[] = []
  const first = result(await bridge.call(['--session']))
  let progressReady!: () => void
  const progress = new Promise<void>(resolve => { progressReady = resolve })
  const pending = bridge.call(['place', 'gate', join(folder, 'gate')], 2000,
    { report: update => { updates.push(update); progressReady() } })
  const queued = bridge.call(['--session-path'])
  await progress
  await writeFile(join(folder, 'gate'), '')
  const [second, third] = (await Promise.all([pending, queued])).map(result)
  expect([second.pid, third.pid]).toEqual([first.pid, first.pid])
  expect([first.id, second.id, third.id]).toEqual([1, 2, 3])
  expect(updates.map(update => update.message)).toEqual(['current'])
})

it('rejects process failure without replaying placement and recovers for the next request', async () => {
  const first = result(await bridge.call(['--session']))
  await expect(bridge.call(['exit'])).rejects.toThrow('not retried')
  const next = result(await bridge.call(['--session']))
  expect(next.pid).not.toBe(first.pid)
  expect(next.id).toBe(3)
})

it('restarts a timed-out read-only helper without retrying its request', async () => {
  const first = result(await bridge.call(['--session']))
  await expect(bridge.call(['--session', 'gate', join(folder, 'gate')], 80)).rejects.toThrow('timed out')
  const next = result(await bridge.call(['--session']))
  expect(next.pid).not.toBe(first.pid)
})

it('keeps a timed-out placement alive and holds later requests until it finishes', async () => {
  const first = result(await bridge.call(['--session']))
  const gate = join(folder, 'gate')
  await expect(bridge.call(['place', 'gate', gate], 80)).rejects.toThrow('timed out')
  expect(await readFile(gate + '.started', 'utf8')).toBe('2')
  let completed = false
  const next = bridge.call(['--session']).then(reply => { completed = true; return result(reply) })
  await new Promise(resolve => setTimeout(resolve, 40))
  expect(completed).toBe(false)
  await writeFile(gate, '')
  expect((await next).pid).toBe(first.pid)
})

it('ends an invalid protocol gracefully and starts a clean helper on the next request', async () => {
  await expect(bridge.call(['malformed'])).rejects.toThrow('Invalid Pro Tools helper response')
  expect(result(await bridge.call(['--session'])).id).toBe(2)
})

it('closes stdin without interrupting an active placement and rejects queued calls', async () => {
  await bridge.call(['--session'])
  const gate = join(folder, 'gate')
  const pending = bridge.call(['place', 'gate', gate])
  // Wait for the real child to receive placement before signalling EOF.
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await readFile(gate + '.started', 'utf8').catch(() => '') === '2') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  bridge.close()
  await writeFile(gate, '')
  expect(result(await pending).id).toBe(2)
  await expect(bridge.call(['--session'])).rejects.toThrow('has closed')
})
