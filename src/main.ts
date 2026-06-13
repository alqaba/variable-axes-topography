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
  topoBytes: 0,
  lastSliceMs: null,
}

let modelLoaded = false
let baseName = 'model'
// Line count each axis was last sliced at; null = needs compute.
const computedCount: (number | null)[] = [null, null, null]
const inFlight = [false, false, false]
const queuedCount: (number | null)[] = [null, null, null]
const debounceTimers: (ReturnType<typeof setTimeout> | null)[] = [null, null, null]

const panel = new Panel(document.querySelector('#panel')!, state, {
  onAxisEnabled(axis, enabled) {
    state.axes[axis].enabled = enabled
    panel.sync(state)
    viewer.setAxisVisible(axis, enabled)
    if (enabled && computedCount[axis] !== state.axes[axis].count) requestSlice(axis)
    refreshStats()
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
    if (state.axes[i].enabled && stats.segments[i] !== null) {
      stats.topoBytes += stats.segments[i]! * 2 * 3 * 4 // 2 endpoints × xyz × float32
    }
  }
  panel.setStats(stats)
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
      viewer.setTopography(axis, result.positions, state.axes[axis].color, state.axes[axis].enabled)
      stats.segments[axis] = result.segments
      stats.lastSliceMs = result.timeMs
      refreshStats()
      panel.setExportEnabled(viewer.hasTopography())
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
    stats.lastSliceMs = null
    computedCount.fill(null)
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
