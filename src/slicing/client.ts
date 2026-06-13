import type { ModelReadyMessage, SliceResultMessage } from './worker'

export interface ModelInfo {
  triCount: number
  bboxMin: [number, number, number]
  bboxMax: [number, number, number]
}

export interface SliceOutcome {
  axis: 0 | 1 | 2
  count: number
  positions: Float32Array
  scores: Float32Array
  segments: number
  timeMs: number
}

/**
 * Promise wrapper around the slicing worker. A slice result is resolved as
 * `null` when a newer request for the same axis has been issued since.
 */
export class SlicerClient {
  private worker: Worker
  private modelReadyResolve: ((info: ModelInfo) => void) | null = null
  private pending = new Map<number, (outcome: SliceOutcome | null) => void>()
  private latestPerAxis: [number, number, number] = [0, 0, 0]
  private nextId = 1

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (e: MessageEvent<ModelReadyMessage | SliceResultMessage>) => {
      const msg = e.data
      if (msg.type === 'modelReady') {
        this.modelReadyResolve?.({ triCount: msg.triCount, bboxMin: msg.bboxMin, bboxMax: msg.bboxMax })
        this.modelReadyResolve = null
      } else if (msg.type === 'sliceResult') {
        const resolve = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (!resolve) return
        const stale = this.latestPerAxis[msg.axis] !== msg.id
        resolve(stale ? null : {
          axis: msg.axis,
          count: msg.count,
          positions: msg.positions,
          scores: msg.scores,
          segments: msg.segments,
          timeMs: msg.timeMs,
        })
      }
    }
  }

  /** Transfers ownership of the arrays to the worker. */
  setModel(positions: Float32Array, index: Uint32Array | null): Promise<ModelInfo> {
    this.latestPerAxis = [0, 0, 0]
    for (const resolve of this.pending.values()) resolve(null)
    this.pending.clear()
    return new Promise((resolve) => {
      this.modelReadyResolve = resolve
      const transfer: Transferable[] = [positions.buffer]
      if (index) transfer.push(index.buffer)
      this.worker.postMessage({ type: 'setModel', positions, index }, transfer)
    })
  }

  slice(axis: 0 | 1 | 2, count: number): Promise<SliceOutcome | null> {
    const id = this.nextId++
    this.latestPerAxis[axis] = id
    return new Promise((resolve) => {
      this.pending.set(id, resolve)
      this.worker.postMessage({ type: 'slice', id, axis, count })
    })
  }
}
