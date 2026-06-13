import { sliceAxis } from './slicer'
import { computeVertexSaliency } from './saliency'

export interface SetModelMessage {
  type: 'setModel'
  positions: Float32Array
  index: Uint32Array | null
}

export interface SliceMessage {
  type: 'slice'
  id: number
  axis: 0 | 1 | 2
  count: number
}

export interface ModelReadyMessage {
  type: 'modelReady'
  triCount: number
  bboxMin: [number, number, number]
  bboxMax: [number, number, number]
}

export interface SliceResultMessage {
  type: 'sliceResult'
  id: number
  axis: 0 | 1 | 2
  count: number
  positions: Float32Array
  scores: Float32Array
  segments: number
  timeMs: number
}

const post = self.postMessage.bind(self) as (msg: unknown, transfer?: Transferable[]) => void

let positions: Float32Array | null = null
let index: Uint32Array | null = null
let saliency: Float32Array | null = null
const bboxMin: [number, number, number] = [0, 0, 0]
const bboxMax: [number, number, number] = [0, 0, 0]

self.onmessage = (e: MessageEvent<SetModelMessage | SliceMessage>) => {
  const msg = e.data

  if (msg.type === 'setModel') {
    positions = msg.positions
    index = msg.index

    for (let k = 0; k < 3; k++) {
      bboxMin[k] = Infinity
      bboxMax[k] = -Infinity
    }
    for (let i = 0; i < positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = positions[i + k]
        if (v < bboxMin[k]) bboxMin[k] = v
        if (v > bboxMax[k]) bboxMax[k] = v
      }
    }

    // Curvature-proxy saliency, computed once per model for line ranking.
    saliency = index ? computeVertexSaliency(positions, index) : null

    const triCount = index ? index.length / 3 : positions.length / 9
    const ready: ModelReadyMessage = { type: 'modelReady', triCount, bboxMin: [...bboxMin], bboxMax: [...bboxMax] }
    post(ready)
    return
  }

  if (msg.type === 'slice') {
    if (!positions) return
    const t0 = performance.now()
    const result = sliceAxis(positions, index, msg.axis, msg.count, bboxMin[msg.axis], bboxMax[msg.axis], saliency)
    const reply: SliceResultMessage = {
      type: 'sliceResult',
      id: msg.id,
      axis: msg.axis,
      count: msg.count,
      positions: result.positions,
      scores: result.scores,
      segments: result.positions.length / 6,
      timeMs: performance.now() - t0,
    }
    post(reply, [result.positions.buffer, result.scores.buffer])
  }
}
