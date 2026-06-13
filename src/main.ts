import type * as THREE from 'three'
import { createDefaultState, type AxisId } from './state'
import { Viewer } from './viewer'
import { Panel, type StatsData } from './ui/panel'
import { SlicerClient } from './slicing/client'
import { mergeSceneGeometry } from './slicing/merge'
import { loadGLB, createSampleModel } from './loader'
import { exportGLB } from './export/exporter'

const viewport = document.querySelector<HTMLElement>('#viewport')!
const dropEl = document.querySelector<HTMLElement>('#drop')!
const busyEl = document.querySelector<HTMLElement>('#busy')!
const modelNameEl = document.querySelector<HTMLElement>('#model-name')!
const fileInput = document.querySelector<HTMLInputElement>('#file-input')!

const state = createDefaultState()
const viewer = new Viewer(viewport)
const slicer = new SlicerClient()

const stats: StatsData = {
  sourceTris: null,
  sourceBytes: null,
  segments: [null, null, null],
  kept: [null, null, null],
  topoBytes: 0,
  lastSliceMs: null,
  compression: 0,
}

let modelLoaded = false
let baseName = 'model'
// Line count each axis was last sliced at; null = needs compute.
const computedCount: (number | null)[] = [null, null, null]
const inFlight = [false, false, false]
const queuedCount: (number | null)[] = [null, null, null]
const debounceTimers: (ReturnType<typeof setTimeout> | null)[] = [null, null, null]
// Full (uncompressed) slice output per axis; the viewer holds the filtered view.
const axisFull: ({ positions: Float32Array; scores: Float32Array } | null)[] = [null, null, null]
let compressionTimer: ReturnType<typeof setTimeout> | null = null

const panel = new Panel(document.querySelector('#panel')!, state, {
  onAxisEnabled(axis, enabled) {
    state.axes[axis].enabled = enabled
    panel.sync(state)
    viewer.setAxisVisible(axis, enabled)
    if (enabled && (axisFull[axis] === null || computedCount[axis] !== state.axes[axis].count)) {
      requestSlice(axis)
    } else {
      // Toggling changes the global score distribution → re-threshold the rest.
      applyCompression()
    }
  },
  onAxisCount(axis, count) {
    if (state.locked) {
      for (const a of state.axes) a.count = count
    } else {
      state.axes[axis].count = count
    }
    panel.sync(state)
    const targets = state.locked ? ([0, 1, 2] as AxisId[]) : [axis]
    for (const a of targets) {
      if (!state.axes[a].enabled) continue
      if (debounceTimers[a]) clearTimeout(debounceTimers[a]!)
      debounceTimers[a] = setTimeout(() => requestSlice(a), 120)
    }
  },
  onAxisColor(axis, color) {
    state.axes[axis].color = color
    viewer.setAxisColor(axis, color)
  },
  onLockToggle(locked) {
    state.locked = locked
    panel.sync(state)
  },
  onShowMesh(show) {
    state.showSourceMesh = show
    viewer.setModelVisible(show)
  },
  onCompression(value) {
    state.compression = value
    stats.compression = value
    panel.sync(state)
    if (compressionTimer) clearTimeout(compressionTimer)
    compressionTimer = setTimeout(applyCompression, 80)
  },
  async onExport(mode) {
    if (!modelLoaded || !viewer.hasTopography()) return
    setBusy('exporting…')
    try {
      const topo = viewer.visibleTopography()
      if (mode === 'combined' && viewer.getModel()) {
        viewer.useOriginalMaterials(true)
        const model = viewer.getModel()!
        const wasVisible = model.visible
        model.visible = true
        try {
          await exportGLB([model, topo], `${baseName}-topography.glb`)
        } finally {
          model.visible = wasVisible
          viewer.useOriginalMaterials(false)
        }
      } else {
        await exportGLB([topo], `${baseName}-topography-only.glb`)
      }
    } catch (err) {
      console.error(err)
      alert(`Export failed: ${err instanceof Error ? err.message : err}`)
    } finally {
      setBusy(null)
    }
  },
})

function setBusy(text: string | null): void {
  busyEl.hidden = text === null
  if (text) busyEl.textContent = text
}

function refreshStats(): void {
  stats.topoBytes = 0
  for (let i = 0; i < 3; i++) {
    if (!state.axes[i].enabled) continue
    const count = stats.kept[i] ?? stats.segments[i]
    if (count !== null) stats.topoBytes += count * 2 * 3 * 4 // 2 endpoints × xyz × float32
  }
  panel.setStats(stats)
}

/**
 * Score below which segments are dropped, for the current compression
 * percentile. Computed globally across enabled axes so the slider reads as
 * "drop the lowest-saliency X% of all lines". Returns -Infinity (keep all)
 * when compression is off.
 */
function computeThreshold(): number {
  const c = state.compression
  if (c <= 0) return -Infinity
  const BINS = 2048
  const hist = new Uint32Array(BINS)
  let total = 0
  for (let a = 0; a < 3; a++) {
    if (!state.axes[a].enabled) continue
    const full = axisFull[a]
    if (!full || full.scores.length === 0) continue
    const s = full.scores
    for (let i = 0; i < s.length; i++) {
      let b = (s[i] * BINS) | 0
      if (b < 0) b = 0
      else if (b >= BINS) b = BINS - 1
      hist[b]++
      total++
    }
  }
  if (total === 0) return -Infinity
  const target = c * total
  let cum = 0
  for (let b = 0; b < BINS; b++) {
    cum += hist[b]
    if (cum >= target) return (b + 1) / BINS
  }
  return Infinity
}

/** Push the compression-filtered view of each enabled axis into the viewer. */
function applyCompression(): void {
  const thr = computeThreshold()
  for (const axis of [0, 1, 2] as AxisId[]) {
    const full = axisFull[axis]
    if (!full || !state.axes[axis].enabled) {
      stats.kept[axis] = full ? stats.kept[axis] : null
      continue
    }
    if (thr === -Infinity || full.scores.length === 0) {
      viewer.setTopography(axis, full.positions, state.axes[axis].color, true)
      stats.kept[axis] = full.positions.length / 6
      continue
    }
    const segs = full.scores.length
    let keep = 0
    for (let i = 0; i < segs; i++) if (full.scores[i] >= thr) keep++
    const out = new Float32Array(keep * 6)
    let o = 0
    for (let i = 0; i < segs; i++) {
      if (full.scores[i] < thr) continue
      const p = i * 6
      out[o] = full.positions[p]
      out[o + 1] = full.positions[p + 1]
      out[o + 2] = full.positions[p + 2]
      out[o + 3] = full.positions[p + 3]
      out[o + 4] = full.positions[p + 4]
      out[o + 5] = full.positions[p + 5]
      o += 6
    }
    viewer.setTopography(axis, out, state.axes[axis].color, true)
    stats.kept[axis] = keep
  }
  panel.setExportEnabled(viewer.hasTopography())
  refreshStats()
}

function requestSlice(axis: AxisId): void {
  if (!modelLoaded || !state.axes[axis].enabled) return
  const count = state.axes[axis].count
  if (inFlight[axis]) {
    queuedCount[axis] = count
    return
  }
  inFlight[axis] = true
  setBusy('slicing…')
  slicer.slice(axis, count).then((result) => {
    inFlight[axis] = false
    if (result) {
      computedCount[axis] = result.count
      axisFull[axis] = { positions: result.positions, scores: result.scores }
      stats.segments[axis] = result.segments
      stats.lastSliceMs = result.timeMs
      applyCompression() // pushes the filtered geometry + refreshes stats
    }
    const queued = queuedCount[axis]
    queuedCount[axis] = null
    if (queued !== null && queued !== computedCount[axis]) {
      requestSlice(axis)
    } else if (!inFlight.some(Boolean)) {
      setBusy(null)
    }
  })
}

async function setModel(object: THREE.Object3D, name: string): Promise<void> {
  setBusy('preparing model…')
  try {
    const merged = mergeSceneGeometry(object)
    if (!merged) {
      alert('This GLB contains no triangle meshes. Point or line primitives cannot be sliced.')
      return
    }

    viewer.setModel(object, state.showSourceMesh)
    baseName = name.replace(/\.glb$/i, '') || 'model'
    modelNameEl.textContent = `${name} — ${merged.triCount.toLocaleString('en-US')} triangles`
    modelNameEl.hidden = false
    dropEl.style.display = 'none'

    stats.sourceTris = merged.triCount
    stats.sourceBytes = merged.bytes
    stats.segments = [null, null, null]
    stats.kept = [null, null, null]
    stats.lastSliceMs = null
    computedCount.fill(null)
    axisFull[0] = axisFull[1] = axisFull[2] = null
    panel.setExportEnabled(false)
    refreshStats()

    await slicer.setModel(merged.positions, merged.index)
    modelLoaded = true
    for (const axis of [0, 1, 2] as AxisId[]) {
      if (state.axes[axis].enabled) requestSlice(axis)
    }
  } finally {
    if (!inFlight.some(Boolean)) setBusy(null)
  }
}

async function handleFile(file: File): Promise<void> {
  if (!file.name.toLowerCase().endsWith('.glb')) {
    alert('Only .glb files are supported for now.')
    return
  }
  setBusy('loading…')
  try {
    const buffer = await file.arrayBuffer()
    const scene = await loadGLB(buffer, viewer.renderer)
    await setModel(scene, file.name)
  } catch (err) {
    console.error(err)
    setBusy(null)
    alert(`Could not load this GLB: ${err instanceof Error ? err.message : err}`)
  }
}

// --- info dialog ---

const infoDialog = document.querySelector<HTMLDialogElement>('#info-dialog')!
document.querySelector('#info-btn')!.addEventListener('click', () => infoDialog.showModal())
document.querySelector('#info-close')!.addEventListener('click', () => infoDialog.close())
infoDialog.addEventListener('click', (e) => {
  if (e.target === infoDialog) infoDialog.close() // backdrop click
})

// --- file input wiring ---

document.querySelector('#browse')!.addEventListener('click', () => fileInput.click())
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) void handleFile(fileInput.files[0])
  fileInput.value = ''
})

document.querySelector('#sample')!.addEventListener('click', () => {
  void setModel(createSampleModel(), 'sample-torus-knot.glb')
})

viewport.addEventListener('dragover', (e) => {
  e.preventDefault()
  dropEl.classList.add('drag')
  dropEl.style.display = ''
})

viewport.addEventListener('dragleave', () => {
  dropEl.classList.remove('drag')
  if (modelLoaded) dropEl.style.display = 'none'
})

viewport.addEventListener('drop', (e) => {
  e.preventDefault()
  dropEl.classList.remove('drag')
  if (modelLoaded) dropEl.style.display = 'none'
  const file = e.dataTransfer?.files?.[0]
  if (file) void handleFile(file)
})
