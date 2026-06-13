/**
 * Per-vertex saliency — "how much does this part of the surface matter
 * perceptually", in [0, 1]. Used to rank topography lines for compression
 * (drop low-saliency lines first) and to weight the fidelity metric.
 *
 * Tier 0 (`computeVertexSaliency`) is a cheap local-curvature proxy: the
 * deviation of each vertex normal from the average of its 1-ring neighbours.
 * It runs in one linear pass and is what the live website uses.
 *
 * Tier 1 (`computeVertexSaliencyMultiScale`) is a grid-accelerated
 * center-surround multi-scale saliency in the spirit of Lee, Varshney &
 * Jacobs (2005), intended for the offline evaluation harness. It is heavier
 * and not wired into the interactive UI.
 *
 * Both take a *merged, indexed* triangle geometry (see slicing/merge.ts).
 */

const EPS = 1e-12

/** Area-weighted per-vertex normals, normalised. */
function vertexNormals(positions: Float32Array, index: Uint32Array): Float32Array {
  const vCount = positions.length / 3
  const normals = new Float32Array(positions.length)
  const faceCount = index.length / 3

  for (let f = 0; f < faceCount; f++) {
    const a = index[f * 3] * 3
    const b = index[f * 3 + 1] * 3
    const c = index[f * 3 + 2] * 3

    const e1x = positions[b] - positions[a]
    const e1y = positions[b + 1] - positions[a + 1]
    const e1z = positions[b + 2] - positions[a + 2]
    const e2x = positions[c] - positions[a]
    const e2y = positions[c + 1] - positions[a + 1]
    const e2z = positions[c + 2] - positions[a + 2]

    // Cross product; magnitude is proportional to twice the triangle area,
    // so accumulating it area-weights the vertex normals.
    const nx = e1y * e2z - e1z * e2y
    const ny = e1z * e2x - e1x * e2z
    const nz = e1x * e2y - e1y * e2x

    normals[a] += nx; normals[a + 1] += ny; normals[a + 2] += nz
    normals[b] += nx; normals[b + 1] += ny; normals[b + 2] += nz
    normals[c] += nx; normals[c + 1] += ny; normals[c + 2] += nz
  }

  for (let v = 0; v < vCount; v++) {
    const o = v * 3
    const len = Math.hypot(normals[o], normals[o + 1], normals[o + 2])
    if (len > EPS) {
      normals[o] /= len
      normals[o + 1] /= len
      normals[o + 2] /= len
    }
  }
  return normals
}

/** Rescale raw scores into [0, 1] by a robust (high-percentile) maximum. */
function normaliseRobust(raw: Float32Array, percentile = 0.99): Float32Array {
  const BINS = 2048
  let max = 0
  for (let i = 0; i < raw.length; i++) if (raw[i] > max) max = raw[i]
  if (max <= EPS) return raw // already all-zero

  const hist = new Uint32Array(BINS)
  for (let i = 0; i < raw.length; i++) {
    let b = ((raw[i] / max) * BINS) | 0
    if (b >= BINS) b = BINS - 1
    hist[b]++
  }
  const target = percentile * raw.length
  let cum = 0
  let cutoffBin = BINS - 1
  for (let b = 0; b < BINS; b++) {
    cum += hist[b]
    if (cum >= target) { cutoffBin = b; break }
  }
  const cutoff = ((cutoffBin + 1) / BINS) * max
  const scale = cutoff > EPS ? 1 / cutoff : 0

  const out = new Float32Array(raw.length)
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i] * scale
    out[i] = s > 1 ? 1 : s < 0 ? 0 : s
  }
  return out
}

/**
 * Tier 0: local-curvature proxy. `1 - n_v · mean(n_neighbour)` per vertex,
 * normalised to [0, 1]. Flat regions → ~0, creases/relief → high.
 *
 * Note: adjacency comes from the index, so the mesh should be welded for the
 * neighbourhood to be meaningful; on unwelded soup the estimate degrades
 * gracefully (duplicated verts simply see fewer neighbours).
 */
export function computeVertexSaliency(positions: Float32Array, index: Uint32Array): Float32Array {
  const vCount = positions.length / 3
  const normals = vertexNormals(positions, index)

  // Sum of neighbour vertex normals over the 1-ring.
  const accum = new Float32Array(positions.length)
  const faceCount = index.length / 3
  for (let f = 0; f < faceCount; f++) {
    const a = index[f * 3]
    const b = index[f * 3 + 1]
    const c = index[f * 3 + 2]
    addNeighbour(accum, normals, a, b, c)
    addNeighbour(accum, normals, b, a, c)
    addNeighbour(accum, normals, c, a, b)
  }

  const raw = new Float32Array(vCount)
  for (let v = 0; v < vCount; v++) {
    const o = v * 3
    const len = Math.hypot(accum[o], accum[o + 1], accum[o + 2])
    if (len <= EPS) { raw[v] = 0; continue }
    const dot = (normals[o] * accum[o] + normals[o + 1] * accum[o + 1] + normals[o + 2] * accum[o + 2]) / len
    raw[v] = 1 - Math.max(-1, Math.min(1, dot)) // [0, 2]
  }

  return normaliseRobust(raw)
}

function addNeighbour(accum: Float32Array, normals: Float32Array, v: number, n1: number, n2: number): void {
  const o = v * 3, a = n1 * 3, b = n2 * 3
  accum[o] += normals[a] + normals[b]
  accum[o + 1] += normals[a + 1] + normals[b + 1]
  accum[o + 2] += normals[a + 2] + normals[b + 2]
}

// ---------------------------------------------------------------------------
// Tier 1 — multi-scale center-surround saliency (offline harness only)
// ---------------------------------------------------------------------------

/** Uniform spatial hash grid for radius queries over a point set. */
class Grid {
  private positions: Float32Array
  private cell: number
  private map = new Map<number, number[]>()
  private minX: number; private minY: number; private minZ: number

  constructor(positions: Float32Array, cell: number, min: [number, number, number]) {
    this.positions = positions
    this.cell = cell
    ;[this.minX, this.minY, this.minZ] = min
    const vCount = positions.length / 3
    for (let v = 0; v < vCount; v++) {
      const key = this.key(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])
      let bucket = this.map.get(key)
      if (!bucket) { bucket = []; this.map.set(key, bucket) }
      bucket.push(v)
    }
  }

  private key(x: number, y: number, z: number): number {
    const ix = Math.floor((x - this.minX) / this.cell)
    const iy = Math.floor((y - this.minY) / this.cell)
    const iz = Math.floor((z - this.minZ) / this.cell)
    // Cantor-ish hash; collisions are fine (buckets are verified by distance).
    return (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0)
  }

  /** Invoke `cb` for every vertex within `radius` of point (x,y,z). */
  forEachWithin(x: number, y: number, z: number, radius: number, cb: (v: number, d2: number) => void): void {
    const r = Math.max(1, Math.ceil(radius / this.cell))
    const ix = Math.floor((x - this.minX) / this.cell)
    const iy = Math.floor((y - this.minY) / this.cell)
    const iz = Math.floor((z - this.minZ) / this.cell)
    const r2 = radius * radius
    for (let dx = -r; dx <= r; dx++)
      for (let dy = -r; dy <= r; dy++)
        for (let dz = -r; dz <= r; dz++) {
          const gx = ix + dx, gy = iy + dy, gz = iz + dz
          const key = (((gx * 73856093) ^ (gy * 19349663) ^ (gz * 83492791)) >>> 0)
          const bucket = this.map.get(key)
          if (!bucket) continue
          for (const v of bucket) {
            const px = this.positions[v * 3] - x
            const py = this.positions[v * 3 + 1] - y
            const pz = this.positions[v * 3 + 2] - z
            const d2 = px * px + py * py + pz * pz
            if (d2 <= r2) cb(v, d2)
          }
        }
  }
}

/** Per-vertex mean curvature magnitude — the Tier-0 raw signal, un-normalised. */
function meanCurvature(positions: Float32Array, index: Uint32Array): Float32Array {
  const vCount = positions.length / 3
  const normals = vertexNormals(positions, index)
  const accum = new Float32Array(positions.length)
  const faceCount = index.length / 3
  for (let f = 0; f < faceCount; f++) {
    const a = index[f * 3], b = index[f * 3 + 1], c = index[f * 3 + 2]
    addNeighbour(accum, normals, a, b, c)
    addNeighbour(accum, normals, b, a, c)
    addNeighbour(accum, normals, c, a, b)
  }
  const curv = new Float32Array(vCount)
  for (let v = 0; v < vCount; v++) {
    const o = v * 3
    const len = Math.hypot(accum[o], accum[o + 1], accum[o + 2])
    if (len <= EPS) continue
    const dot = (normals[o] * accum[o] + normals[o + 1] * accum[o + 1] + normals[o + 2] * accum[o + 2]) / len
    curv[v] = 1 - Math.max(-1, Math.min(1, dot))
  }
  return curv
}

export interface MultiScaleOptions {
  /** Scale fractions of the bbox diagonal, e.g. [0.003, 0.006, 0.012, 0.024]. */
  scales?: number[]
  bboxMin: [number, number, number]
  bboxMax: [number, number, number]
}

/**
 * Tier 1: sum of center-surround differences |G(C,σ) − G(C,2σ)| across scales,
 * normalised to [0, 1]. Gaussian-weighted curvature averages are gathered over
 * Euclidean neighbourhoods via a spatial grid (geodesic neighbourhoods are
 * approximated by Euclidean radius, which the plan accepts).
 */
export function computeVertexSaliencyMultiScale(
  positions: Float32Array,
  index: Uint32Array,
  opts: MultiScaleOptions,
): Float32Array {
  const vCount = positions.length / 3
  const curv = meanCurvature(positions, index)

  const dx = opts.bboxMax[0] - opts.bboxMin[0]
  const dy = opts.bboxMax[1] - opts.bboxMin[1]
  const dz = opts.bboxMax[2] - opts.bboxMin[2]
  const diag = Math.hypot(dx, dy, dz) || 1
  const scales = opts.scales ?? [0.003, 0.006, 0.012, 0.024]

  const saliency = new Float32Array(vCount)

  for (const frac of scales) {
    const sigma = frac * diag
    const gNear = gaussianAverage(positions, curv, sigma, opts.bboxMin)
    const gFar = gaussianAverage(positions, curv, 2 * sigma, opts.bboxMin)
    for (let v = 0; v < vCount; v++) saliency[v] += Math.abs(gNear[v] - gFar[v])
  }

  return normaliseRobust(saliency)
}

/** Gaussian-weighted average of `values` within ~3σ, per vertex. */
function gaussianAverage(
  positions: Float32Array,
  values: Float32Array,
  sigma: number,
  min: [number, number, number],
): Float32Array {
  const vCount = positions.length / 3
  const grid = new Grid(positions, Math.max(sigma, 1e-6), min)
  const radius = 3 * sigma
  const twoSigma2 = 2 * sigma * sigma
  const out = new Float32Array(vCount)

  for (let v = 0; v < vCount; v++) {
    const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2]
    let wSum = 0, vSum = 0
    grid.forEachWithin(x, y, z, radius, (u, d2) => {
      const w = Math.exp(-d2 / twoSigma2)
      wSum += w
      vSum += w * values[u]
    })
    out[v] = wSum > EPS ? vSum / wSum : values[v]
  }
  return out
}
