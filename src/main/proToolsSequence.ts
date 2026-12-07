import { isConfirmedPlacement, type ProToolsPlacement, type ProToolsSequenceCursor,
  type ProToolsSequencePlacement, type ProToolsTarget, type ProToolsTransfer } from '../shared/proTools'
import type { ProToolsOperation, ProToolsWork } from './proToolsOperation'

export interface SequenceSound { id: number; path: string; filename: string; channels: number | null }

// A confirmed item is never replayed. Its exact rendered length advances the next placement.
export async function spotSequence(sounds: readonly SequenceSound[], target: ProToolsTarget,
  operation: ProToolsOperation, actions: {
    prepare: (sound: SequenceSound, work: ProToolsWork) => Promise<ProToolsTransfer>
    place: (transfer: ProToolsTransfer, cursor: ProToolsSequenceCursor, work: ProToolsWork) => Promise<ProToolsPlacement>
    confirmed: (sound: SequenceSound, placement: ProToolsPlacement) => void
  }): Promise<ProToolsSequencePlacement> {
  if (sounds.length < 2 || !target.position || !/^\d+$/.test(target.position))
    throw new Error('Select at least two sounds and a valid Pro Tools insertion.')
  let position = BigInt(target.position)
  let previous: ProToolsSequenceCursor['previous']
  let completed = 0
  let handingOff = false
  let current: SequenceSound | undefined
  try {
    for (const sound of sounds) {
      current = sound
      operation.signal.throwIfAborted()
      const work: ProToolsWork = { signal: operation.signal,
        report: update => operation.report({ ...update, message: `${completed + 1}/${sounds.length} · ${sound.filename} · ${update.message}` }) }
      work.report!({ phase: 'source', message: 'Preparing sound…' })
      const transfer = await actions.prepare(sound, work)
      const frames = (transfer.clipRegion?.endFrame ?? transfer.outputFrames) - (transfer.clipRegion?.startFrame ?? 0)
      if (!Number.isSafeInteger(frames) || frames < 1) throw new Error('Invalid prepared clip duration.')
      operation.handoff()
      handingOff = true
      const result = await actions.place(transfer, { position: String(position), previous }, work)
      if (!isConfirmedPlacement(result)) {
        return { error: `${completed}/${sounds.length} clips confirmed. ${sound.filename}: ${result.error || 'Placement status unknown. Check the Pro Tools timeline.'}`,
          retryable: completed === 0 && result.retryable === true, completed, total: sounds.length, failedSourcePath: sound.path }
      }
      handingOff = false
      completed++
      actions.confirmed(sound, result)
      previous = { start: String(position), end: String(position + BigInt(frames)) }
      position += BigInt(frames)
      if (completed < sounds.length) operation.prepareNext(result)
    }
    operation.report({ phase: 'done', message: `${completed}/${sounds.length} clips placed consecutively.`, completed, total: sounds.length })
    return { message: `Placed ${completed} clips consecutively on ${target.name}.`, retryable: false, completed, total: sounds.length }
  } catch (error) {
    if (operation.isCancellation(error)) return { cancelled: true, retryable: completed === 0, completed, total: sounds.length }
    return { error: `${completed}/${sounds.length} clips confirmed. ${current?.filename ?? 'Sequence'}: ${handingOff
      ? 'Placement status unknown. Check the Pro Tools timeline before retrying.' : error instanceof Error ? error.message : String(error)}`,
      retryable: !handingOff && completed === 0, completed, total: sounds.length, failedSourcePath: current?.path }
  }
}
