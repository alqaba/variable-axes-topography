/**
 * Offline evaluation harness — produces the paper's §6.3 saliency-weighted
 * fidelity number and a per-sample heatmap.
 *
 * Method (independent of the live website):
 *   1. Load a GLB (uncompressed) or generate a sample sphere.
 *   2. Compute per-vertex saliency (Tier-1 multi-scale by default; --tier0 for
 *      the cheap curvature proxy the website uses).
 *   3. Slice the model into topography lines along X, Y, Z (reusing the exact
 *      production slicer).
 *   4. Sample M points on the original surface (area-weighted, seeded).
 *   5. For each, distance to the nearest topography line → deviation dᵢ.
 *   6. Report the saliency-weighted error Σwᵢdᵢ/Σwᵢ vs. the unweighted mean.
 *      weighted ≪ unweighted ⇒ deviation concentrates in low-saliency regions.
 *
 * Run: node --experimental-strip-types tools/evaluate.ts [model.glb] [opts]
 *   --lines N     planes per axis            (default 64)
 *   --samples M   surface samples            (default 50000)
 *   --tier0       use curvature-proxy saliency instead of multi-scale
 *   --seed S      PRNG seed                  (default 1)
 *   --out PATH    heatmap CSV path           (default ./evaluation-heatmap.csv)
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { sliceAxis } from '../src/slicing/slicer.ts'
import { computeVertexSaliency, computeVertexSaliencyMultiScale } from '../src/slicing/saliency.ts'

// ---------------------------------------------------------------------------
// args
// ---------------------------------------------------------------------------

interface Args {
  file: string | null
  lines: number
  samples: number
  compression: number
  tier0: boolean
  seed: number
  out: string
}

function parseArgs(argv: string[]): Args {
  const a: Args = { file: null, lines: 64, samples: 50000, compression: 0.6, tier0: false, seed: 1, out: 'evaluation-heatmap.csv' }
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]
    if (t === '--lines') a.lines = Number(argv[++i])
    else if (t === '--samples') a.samples = Number(argv[++i])
    else if (t === '--compression') { const v = Number(argv[++i]); a.compression = v > 1 ? v / 100 : v }
    else if (t === '--tier0') a.tier0 = true
    else if (t === '--seed') a.seed = Number(argv[++i])
    else if (t === '--out') a.out = argv[++i]
    else if (!t.startsWith('--')) a.file = t
  }
  return a
}

/** Score threshold for a compression percentile, via a 2048-bin histogram. */
function compressionThreshold(scores: Float32Array, fraction: number): number {
  if (fraction <= 0 || scores.length === 0) return -Infinity
  const BINS = 2048
  const hist = new Uint32Array(BINS)
  for (let i = 0; i < scores.length; i++) {
    let b = (scores[i] * BINS) | 0
    if (b < 0) b = 0; else if (b >= BINS) b = BINS - 1
    hist[b]++
  }
  const target = fraction * scores.length
  let cum = 0
  for (let b = 0; b < BINS; b++) {
    cum += hist[b]
    if (cum >= target) return (b + 1) / BINS
  }
  return Infinity
}

// ---------------------------------------------------------------------------
// minimal matrix math
// ---------------------------------------------------------------------------

type Mat4 = Float64Array

function identity(): Mat4 {
  const m = new Float64Array(16)
  m[0] = m[5] = m[10] = m[15] = 1
  return m
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const o = new Float64Array(16)
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++)
      o[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3]
  return o
}

function compose(t?: number[], r?: number[], s?: number[]): Mat4 {
  const tx = t?.[0] ?? 0, ty = t?.[1] ?? 0, tz = t?.[2] ?? 0
  const qx = r?.[0] ?? 0, qy = r?.[1] ?? 0, qz = r?.[2] ?? 0, qw = r?.[3] ?? 1
  const sx = s?.[0] ?? 1, sy = s?.[1] ?? 1, sz = s?.[2] ?? 1
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz
  const xx = qx * x2, xy = qx * y2, xz = qx * z2
  const yy = qy * y2, yz = qy * z2, zz = qz * z2
  const wx = qw * x2, wy = qw * y2, wz = qw * z2
  const m = new Float64Array(16)
  m[0] = (1 - (yy + zz)) * sx; m[1] = (xy + wz) * sx; m[2] = (xz - wy) * sx; m[3] = 0
  m[4] = (xy - wz) * sy; m[5] = (1 - (xx + zz)) * sy; m[6] = (yz + wx) * sy; m[7] = 0
  m[8] = (xz + wy) * sz; m[9] = (yz - wx) * sz; m[10] = (1 - (xx + yy)) * sz; m[11] = 0
  m[12] = tx; m[13] = ty; m[14] = tz; m[15] = 1
  return m
}

// ---------------------------------------------------------------------------
// GLB parsing (uncompressed)
// ---------------------------------------------------------------------------

interface Mesh {
  positions: Float32Array
  index: Uint32Array
}

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
const TYPE_COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }

function readAccessor(gltf: any, bin: Uint8Array, accessorIndex: number): Float64Array {
  const acc = gltf.accessors[accessorIndex]
  const view = gltf.bufferViews[acc.bufferView]
  const compBytes = COMPONENT_BYTES[acc.componentType]
  const numComp = TYPE_COMPONENTS[acc.type]
  const byteOffset = (view.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const stride = view.byteStride ?? compBytes * numComp
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const out = new Float64Array(acc.count * numComp)

  for (let i = 0; i < acc.count; i++) {
    const base = byteOffset + i * stride
    for (let c = 0; c < numComp; c++) {
      const p = base + c * compBytes
      let v: number
      switch (acc.componentType) {
        case 5126: v = dv.getFloat32(p, true); break
        case 5125: v = dv.getUint32(p, true); break
        case 5123: v = dv.getUint16(p, true); break
        case 5121: v = dv.getUint8(p); break
        case 5122: v = dv.getInt16(p, true); break
        case 5120: v = dv.getInt8(p); break
        default: throw new Error(`unsupported componentType ${acc.componentType}`)
      }
      out[i * numComp + c] = v
    }
  }
  return out
}

function parseGLB(buffer: Buffer): Mesh {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB (bad magic)')
  const jsonLen = dv.getUint32(12, true)
  const json = JSON.parse(buffer.subarray(20, 20 + jsonLen).toString('utf8'))
  // BIN chunk follows the JSON chunk.
  const binChunkStart = 20 + jsonLen
  const binLen = dv.getUint32(binChunkStart, true)
  const bin = new Uint8Array(buffer.buffer, buffer.byteOffset + binChunkStart + 8, binLen)

  const positionsOut: number[] = []
  const indexOut: number[] = []
  let vertexBase = 0

  const visit = (nodeIndex: number, parent: Mat4): void => {
    const node = json.nodes[nodeIndex]
    const local = node.matrix ? Float64Array.from(node.matrix) : compose(node.translation, node.rotation, node.scale)
    const world = multiply(parent, local)

    if (node.mesh !== undefined) {
      for (const prim of json.meshes[node.mesh].primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue // triangles only
        if (prim.extensions?.KHR_draco_mesh_compression)
          throw new Error('Draco-compressed GLB is not supported by the harness; export an uncompressed GLB.')
        const pos = readAccessor(json, bin, prim.attributes.POSITION)
        const vCount = pos.length / 3
        for (let i = 0; i < vCount; i++) {
          const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]
          positionsOut.push(
            world[0] * x + world[4] * y + world[8] * z + world[12],
            world[1] * x + world[5] * y + world[9] * z + world[13],
            world[2] * x + world[6] * y + world[10] * z + world[14],
          )
        }
        if (prim.indices !== undefined) {
          const idx = readAccessor(json, bin, prim.indices)
          for (let i = 0; i < idx.length; i++) indexOut.push(vertexBase + idx[i])
        } else {
          for (let i = 0; i < vCount; i++) indexOut.push(vertexBase + i)
        }
        vertexBase += vCount
      }
    }
    for (const child of node.children ?? []) visit(child, world)
  }

  const scene = json.scenes[json.scene ?? 0]
  for (const root of scene.nodes) visit(root, identity())

  if (positionsOut.length === 0) throw new Error('no triangle meshes found in GLB')
  return { positions: new Float32Array(positionsOut), index: new Uint32Array(indexOut) }
}

// ---------------------------------------------------------------------------
// sample mesh (when no file given) — a subdivided UV sphere with a dimple
// ---------------------------------------------------------------------------

function sampleSphere(rings = 96, sectors = 96): Mesh {
  const positions: number[] = []
  const index: number[] = []
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI
    for (let s = 0; s <= sectors; s++) {
      const theta = (s / sectors) * 2 * Math.PI
      // A localized bump makes one region high-curvature (high saliency).
      const bump = 0.12 * Math.exp(-(((phi - 1.2) ** 2 + (theta - 3.0) ** 2) / 0.05))
      const rad = 1 + bump
      positions.push(rad * Math.sin(phi) * Math.cos(theta), rad * Math.cos(phi), rad * Math.sin(phi) * Math.sin(theta))
    }
  }
  const row = sectors + 1
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sectors; s++) {
      const a = r * row + s, b = a + row
      index.push(a, b, a + 1, a + 1, b, b + 1)
    }
  }
  return { positions: new Float32Array(positions), index: new Uint32Array(index) }
}

// ---------------------------------------------------------------------------
// geometry helpers
// ---------------------------------------------------------------------------

function bbox(positions: Float32Array): { min: [number, number, number]; max: [number, number, number]; diag: number } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k]
      if (v < min[k]) min[k] = v
      if (v > max[k]) max[k] = v
    }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2])
  return { min, max, diag }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Sample { x: number; y: number; z: number; saliency: number }

/** Area-weighted surface samples with barycentric-interpolated saliency. */
function sampleSurface(mesh: Mesh, saliency: Float32Array, m: number, rand: () => number): Sample[] {
  const { positions, index } = mesh
  const faceCount = index.length / 3
  const cum = new Float64Array(faceCount)
  let total = 0
  for (let f = 0; f < faceCount; f++) {
    const a = index[f * 3] * 3, b = index[f * 3 + 1] * 3, c = index[f * 3 + 2] * 3
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2]
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2]
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x
    total += 0.5 * Math.hypot(nx, ny, nz)
    cum[f] = total
  }

  const samples: Sample[] = new Array(m)
  for (let i = 0; i < m; i++) {
    const target = rand() * total
    // binary search the cumulative area
    let lo = 0, hi = faceCount - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cum[mid] < target) lo = mid + 1
      else hi = mid
    }
    const f = lo
    const ia = index[f * 3], ib = index[f * 3 + 1], ic = index[f * 3 + 2]
    let u = rand(), v = rand()
    if (u + v > 1) { u = 1 - u; v = 1 - v }
    const w = 1 - u - v
    const a = ia * 3, b = ib * 3, c = ic * 3
    samples[i] = {
      x: w * positions[a] + u * positions[b] + v * positions[c],
      y: w * positions[a + 1] + u * positions[b + 1] + v * positions[c + 1],
      z: w * positions[a + 2] + u * positions[b + 2] + v * positions[c + 2],
      saliency: w * saliency[ia] + u * saliency[ib] + v * saliency[ic],
    }
  }
  return samples
}

// ---------------------------------------------------------------------------
// nearest topography line
// ---------------------------------------------------------------------------

function pointSegDist2(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az
  const ab2 = abx * abx + aby * aby + abz * abz
  let t = ab2 > 0 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2 : 0
  if (t < 0) t = 0; else if (t > 1) t = 1
  const cx = ax + abx * t, cy = ay + aby * t, cz = az + abz * t
  const dx = px - cx, dy = py - cy, dz = pz - cz
  return dx * dx + dy * dy + dz * dz
}

/** Grid over segment midpoints; expanding-shell nearest search. */
class SegGrid {
  private seg: Float32Array
  private cell: number
  private map = new Map<number, number[]>()
  private minX: number; private minY: number; private minZ: number
  private halfMaxLen = 0

  constructor(seg: Float32Array, cell: number, min: [number, number, number]) {
    this.seg = seg
    this.cell = cell
    ;[this.minX, this.minY, this.minZ] = min
    const n = seg.length / 6
    for (let s = 0; s < n; s++) {
      const o = s * 6
      const mx = (seg[o] + seg[o + 3]) / 2, my = (seg[o + 1] + seg[o + 4]) / 2, mz = (seg[o + 2] + seg[o + 5]) / 2
      const len = Math.hypot(seg[o + 3] - seg[o], seg[o + 4] - seg[o + 1], seg[o + 5] - seg[o + 2])
      if (len / 2 > this.halfMaxLen) this.halfMaxLen = len / 2
      const key = this.key(mx, my, mz)
      let bucket = this.map.get(key)
      if (!bucket) { bucket = []; this.map.set(key, bucket) }
      bucket.push(s)
    }
  }

  private key(x: number, y: number, z: number): number {
    const ix = Math.floor((x - this.minX) / this.cell)
    const iy = Math.floor((y - this.minY) / this.cell)
    const iz = Math.floor((z - this.minZ) / this.cell)
    return (((ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791)) >>> 0)
  }

  nearestDist(px: number, py: number, pz: number): number {
    const ix = Math.floor((px - this.minX) / this.cell)
    const iy = Math.floor((py - this.minY) / this.cell)
    const iz = Math.floor((pz - this.minZ) / this.cell)
    let best = Infinity
    const maxRing = 64
    for (let ring = 0; ring <= maxRing; ring++) {
      // scan the shell of cells at Chebyshev distance `ring`
      for (let dx = -ring; dx <= ring; dx++)
        for (let dy = -ring; dy <= ring; dy++)
          for (let dz = -ring; dz <= ring; dz++) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== ring) continue
            const gx = ix + dx, gy = iy + dy, gz = iz + dz
            const bucket = this.map.get((((gx * 73856093) ^ (gy * 19349663) ^ (gz * 83492791)) >>> 0))
            if (!bucket) continue
            for (const s of bucket) {
              const o = s * 6
              const d2 = pointSegDist2(px, py, pz, this.seg[o], this.seg[o + 1], this.seg[o + 2], this.seg[o + 3], this.seg[o + 4], this.seg[o + 5])
              if (d2 < best) best = d2
            }
          }
      // Safe to stop once the best found is within the radius already covered
      // (minus the half-length slack, since we index by midpoint).
      const covered = ring * this.cell - this.halfMaxLen
      if (best < Infinity && Math.sqrt(best) <= covered) break
    }
    return Math.sqrt(best)
  }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function main(): void {
  const args = parseArgs(process.argv.slice(2))

  const mesh = args.file ? parseGLB(readFileSync(args.file)) : sampleSphere()
  const triCount = mesh.index.length / 3
  const box = bbox(mesh.positions)
  console.log(`model: ${args.file ?? '(sample sphere)'} — ${triCount.toLocaleString()} triangles, bbox diag ${box.diag.toFixed(4)}`)

  console.log(`saliency: ${args.tier0 ? 'Tier 0 (curvature proxy)' : 'Tier 1 (multi-scale)'} …`)
  const tSal = Date.now()
  const saliency = args.tier0
    ? computeVertexSaliency(mesh.positions, mesh.index)
    : computeVertexSaliencyMultiScale(mesh.positions, mesh.index, { bboxMin: box.min, bboxMax: box.max })
  console.log(`  done in ${Date.now() - tSal} ms`)

  // Slice all three axes (with saliency, for ranking) and concatenate.
  const posParts: Float32Array[] = []
  const scoreParts: Float32Array[] = []
  let segCount = 0
  for (let axis = 0; axis < 3; axis++) {
    const r = sliceAxis(mesh.positions, mesh.index, axis as 0 | 1 | 2, args.lines, box.min[axis], box.max[axis], saliency)
    posParts.push(r.positions)
    scoreParts.push(r.scores)
    segCount += r.positions.length / 6
  }
  const allPos = new Float32Array(segCount * 6)
  const allScore = new Float32Array(segCount)
  let off = 0, soff = 0
  for (let i = 0; i < posParts.length; i++) {
    allPos.set(posParts[i], off); off += posParts[i].length
    allScore.set(scoreParts[i], soff); soff += scoreParts[i].length
  }

  // Compress: keep only the highest-saliency lines (Figure 4 ranking applied).
  const thr = compressionThreshold(allScore, args.compression)
  let kept = 0
  for (let s = 0; s < segCount; s++) if (allScore[s] >= thr) kept++
  const lines = new Float32Array(kept * 6)
  let k = 0
  for (let s = 0; s < segCount; s++) {
    if (allScore[s] < thr) continue
    lines.set(allPos.subarray(s * 6, s * 6 + 6), k * 6)
    k++
  }
  console.log(
    `topography: ${args.lines} lines/axis → ${segCount.toLocaleString()} segments; ` +
    `compression ${Math.round(args.compression * 100)}% → kept ${kept.toLocaleString()} (dropped ${(((segCount - kept) / segCount) * 100).toFixed(0)}%)`,
  )

  // Cell size ≈ the largest slice spacing so adjacent contours are ~1 cell apart.
  const maxStep = Math.max(
    (box.max[0] - box.min[0]) / args.lines,
    (box.max[1] - box.min[1]) / args.lines,
    (box.max[2] - box.min[2]) / args.lines,
  )
  const grid = new SegGrid(lines, Math.max(maxStep, box.diag * 1e-4), box.min)

  const rand = mulberry32(args.seed)
  const samples = sampleSurface(mesh, saliency, args.samples, rand)
  console.log(`evaluating ${args.samples.toLocaleString()} surface samples …`)

  let sumD = 0, sumWD = 0, sumW = 0, maxD = 0
  const rows: string[] = ['x,y,z,deviation,deviation_pct_diag,saliency']
  for (const p of samples) {
    const d = grid.nearestDist(p.x, p.y, p.z)
    const w = p.saliency
    sumD += d
    sumWD += w * d
    sumW += w
    if (d > maxD) maxD = d
    rows.push(`${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)},${d.toFixed(6)},${((d / box.diag) * 100).toFixed(4)},${w.toFixed(4)}`)
  }

  const unweighted = sumD / samples.length
  const weighted = sumW > 0 ? sumWD / sumW : unweighted
  const pct = (x: number) => ((x / box.diag) * 100).toFixed(4) + '%'

  writeFileSync(args.out, rows.join('\n'))

  console.log('\n── §6.3 saliency-weighted fidelity ──────────────────────────')
  console.log(`  unweighted mean deviation : ${unweighted.toExponential(3)}  (${pct(unweighted)} of diag)`)
  console.log(`  saliency-weighted deviation: ${weighted.toExponential(3)}  (${pct(weighted)} of diag)`)
  console.log(`  max deviation              : ${maxD.toExponential(3)}  (${pct(maxD)} of diag)`)
  console.log(`  weighted / unweighted ratio: ${(weighted / unweighted).toFixed(3)}`)
  console.log(
    weighted < unweighted
      ? '  → deviation concentrates in LOW-saliency regions (the method preserves what matters).'
      : '  → no saliency advantage on this model/params.',
  )
  console.log(`\nheatmap written: ${args.out} (${samples.length.toLocaleString()} rows)`)
}

main()
