/**
 * Slice an indexed triangle mesh with `count` evenly spaced planes
 * perpendicular to `axis`.
 *
 * Because the planes are evenly spaced, the planes a triangle straddles form
 * a contiguous index range computed in O(1) from its min/max coordinate along
 * the axis. One linear pass over the triangles therefore handles every plane
 * on the axis at once — no spatial index needed.
 *
 * Planes are inset by half a step from the bounding box faces so a slice
 * never sits exactly on the extremes: t_i = min + extent * (i + 0.5) / count.
 *
 * Returns segment endpoints [x0,y0,z0, x1,y1,z1, ...] and, when a per-vertex
 * saliency array is supplied, one score per segment (mean of its source
 * triangle's vertex saliencies) used for compression ranking.
 */

class GrowBuffer {
  private arr: Float32Array
  private len = 0
  private stride: number

  constructor(stride: number) {
    this.stride = stride
    this.arr = new Float32Array(1 << 16)
  }

  private ensure(): void {
    if (this.len + this.stride > this.arr.length) {
      const next = new Float32Array(this.arr.length * 2)
      next.set(this.arr)
      this.arr = next
    }
  }

  push6(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.ensure()
    const i = this.len
    this.arr[i] = a
    this.arr[i + 1] = b
    this.arr[i + 2] = c
    this.arr[i + 3] = d
    this.arr[i + 4] = e
    this.arr[i + 5] = f
    this.len = i + 6
  }

  push1(a: number): void {
    this.ensure()
    this.arr[this.len] = a
    this.len += 1
  }

  toFloat32(): Float32Array {
    return this.arr.slice(0, this.len)
  }
}

export interface SliceResult {
  /** Flat segment endpoints: [x0,y0,z0, x1,y1,z1, ...]. */
  positions: Float32Array
  /** One saliency score per segment (empty when no saliency was supplied). */
  scores: Float32Array
}

export function sliceAxis(
  positions: Float32Array,
  index: Uint32Array | null,
  axis: 0 | 1 | 2,
  count: number,
  min: number,
  max: number,
  vertexSaliency: Float32Array | null = null,
): SliceResult {
  const extent = max - min
  if (!(extent > 0) || count < 1) return { positions: new Float32Array(0), scores: new Float32Array(0) }

  const step = extent / count
  const out = new GrowBuffer(6)
  const scoreOut = vertexSaliency ? new GrowBuffer(1) : null
  const triCount = index ? index.length / 3 : positions.length / 9

  for (let t = 0; t < triCount; t++) {
    const vi0 = index ? index[t * 3] : t * 3
    const vi1 = index ? index[t * 3 + 1] : t * 3 + 1
    const vi2 = index ? index[t * 3 + 2] : t * 3 + 2
    const i0 = vi0 * 3, i1 = vi1 * 3, i2 = vi2 * 3

    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2]
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2]
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2]

    const va = axis === 0 ? ax : axis === 1 ? ay : az
    const vb = axis === 0 ? bx : axis === 1 ? by : bz
    const vc = axis === 0 ? cx : axis === 1 ? cy : cz

    const tMin = Math.min(va, vb, vc)
    const tMax = Math.max(va, vb, vc)

    // Smallest/largest plane index whose value lies inside [tMin, tMax].
    let p0 = Math.ceil((tMin - min) / step - 0.5)
    let p1 = Math.floor((tMax - min) / step - 0.5)
    if (p0 < 0) p0 = 0
    if (p1 > count - 1) p1 = count - 1
    if (p1 < p0) continue

    // Per-triangle saliency is constant across the planes it straddles.
    const score = vertexSaliency
      ? (vertexSaliency[vi0] + vertexSaliency[vi1] + vertexSaliency[vi2]) / 3
      : 0

    for (let p = p0; p <= p1; p++) {
      const v = min + step * (p + 0.5)
      const da = va - v
      const db = vb - v
      const dc = vc - v

      // A vertex exactly on the plane counts as the positive side, so each
      // straddling triangle yields exactly 0 or 2 crossing points.
      const sa = da >= 0
      const sb = db >= 0
      const sc = dc >= 0
      if (sa === sb && sb === sc) continue

      let n = 0
      let x0 = 0, y0 = 0, z0 = 0, x1 = 0, y1 = 0, z1 = 0

      if (sa !== sb) {
        const r = da / (da - db)
        x0 = ax + (bx - ax) * r
        y0 = ay + (by - ay) * r
        z0 = az + (bz - az) * r
        n = 1
      }
      if (sb !== sc) {
        const r = db / (db - dc)
        const px = bx + (cx - bx) * r
        const py = by + (cy - by) * r
        const pz = bz + (cz - bz) * r
        if (n === 0) { x0 = px; y0 = py; z0 = pz; n = 1 }
        else { x1 = px; y1 = py; z1 = pz; n = 2 }
      }
      if (n < 2 && sc !== sa) {
        const r = dc / (dc - da)
        const px = cx + (ax - cx) * r
        const py = cy + (ay - cy) * r
        const pz = cz + (az - cz) * r
        if (n === 0) { x0 = px; y0 = py; z0 = pz; n = 1 }
        else { x1 = px; y1 = py; z1 = pz; n = 2 }
      }

      if (n === 2) {
        out.push6(x0, y0, z0, x1, y1, z1)
        scoreOut?.push1(score)
      }
    }
  }

  return {
    positions: out.toFloat32(),
    scores: scoreOut ? scoreOut.toFloat32() : new Float32Array(0),
  }
}
