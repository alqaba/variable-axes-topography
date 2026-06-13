import {
  AXIS_NAMES,
  SLIDER_MAX,
  INPUT_MAX,
  COUNT_MIN,
  MAX_COMPRESSION,
  clampCount,
  type AppState,
  type AxisId,
} from '../state'

export interface PanelHandlers {
  onAxisEnabled(axis: AxisId, enabled: boolean): void
  onAxisCount(axis: AxisId, count: number): void
  onAxisColor(axis: AxisId, color: string): void
  onLockToggle(locked: boolean): void
  onShowMesh(show: boolean): void
  onCompression(fraction: number): void
  onExport(mode: 'combined' | 'topo-only'): void
}

export interface StatsData {
  sourceTris: number | null
  sourceBytes: number | null
  segments: (number | null)[]
  kept: (number | null)[]
  topoBytes: number
  lastSliceMs: number | null
  compression: number
}

const COMPRESSION_STEP = 1 // percent

export class Panel {
  private root: HTMLElement
  private handlers: PanelHandlers

  constructor(root: HTMLElement, state: AppState, handlers: PanelHandlers) {
    this.root = root
    this.handlers = handlers
    this.render(state)
    this.wire()
    this.sync(state)
  }

  private render(state: AppState): void {
    const axisRows = state.axes
      .map(
        (_, i) => `
      <div class="axis-row" data-axis="${i}">
        <div class="axis-head">
          <input type="checkbox" id="axis-on-${i}" data-role="enabled" />
          <label for="axis-on-${i}">${AXIS_NAMES[i as AxisId]} axis</label>
          <input type="color" data-role="color" title="${AXIS_NAMES[i as AxisId]} line color" />
        </div>
        <div class="axis-controls">
          <input type="range" data-role="slider" min="${COUNT_MIN}" max="${SLIDER_MAX}" step="1" />
          <input type="number" data-role="number" min="${COUNT_MIN}" max="${INPUT_MAX}" step="1" />
        </div>
      </div>`,
      )
      .join('')

    this.root.innerHTML = `
      <section>
        <h2>Topography</h2>
        ${axisRows}
        <div class="perf-hint" id="perf-hint">High line counts may be slow on large models.</div>
        <button id="lock-btn" type="button">🔒 Lock axes together</button>
      </section>
      <section>
        <h2>Compression</h2>
        <div class="axis-controls" style="padding-left:16px">
          <input type="range" id="compression" min="0" max="${Math.round(MAX_COMPRESSION * 100)}" step="${COMPRESSION_STEP}" />
          <input type="number" id="compression-num" min="0" max="${Math.round(MAX_COMPRESSION * 100)}" step="${COMPRESSION_STEP}" />
        </div>
        <p class="hint" id="compression-hint">Drop the lowest-saliency lines first (0% = keep all).</p>
      </section>
      <section>
        <h2>Display</h2>
        <div class="options-row">
          <input type="checkbox" id="show-mesh" />
          <label for="show-mesh">Show source mesh</label>
        </div>
      </section>
      <section>
        <h2>Stats</h2>
        <div id="stats">No model loaded.</div>
      </section>
      <section id="export-section">
        <h2>Export</h2>
        <button class="export-btn" id="export-combined" type="button" disabled>Export GLB — model + topography</button>
        <button class="export-btn" id="export-topo" type="button" disabled>Export GLB — topography only</button>
      </section>
    `
  }

  private wire(): void {
    this.root.querySelectorAll<HTMLElement>('.axis-row').forEach((row) => {
      const axis = Number(row.dataset.axis) as AxisId
      const enabled = row.querySelector<HTMLInputElement>('[data-role="enabled"]')!
      const slider = row.querySelector<HTMLInputElement>('[data-role="slider"]')!
      const number = row.querySelector<HTMLInputElement>('[data-role="number"]')!
      const color = row.querySelector<HTMLInputElement>('[data-role="color"]')!

      enabled.addEventListener('change', () => this.handlers.onAxisEnabled(axis, enabled.checked))
      slider.addEventListener('input', () => this.handlers.onAxisCount(axis, Number(slider.value)))
      number.addEventListener('change', () => this.handlers.onAxisCount(axis, clampCount(Number(number.value))))
      color.addEventListener('input', () => this.handlers.onAxisColor(axis, color.value))
    })

    const lockBtn = this.root.querySelector<HTMLButtonElement>('#lock-btn')!
    lockBtn.addEventListener('click', () => this.handlers.onLockToggle(!lockBtn.classList.contains('active')))

    const showMesh = this.root.querySelector<HTMLInputElement>('#show-mesh')!
    showMesh.addEventListener('change', () => this.handlers.onShowMesh(showMesh.checked))

    const compression = this.root.querySelector<HTMLInputElement>('#compression')!
    const compressionNum = this.root.querySelector<HTMLInputElement>('#compression-num')!
    const emitCompression = (percent: number) => {
      const clamped = Math.max(0, Math.min(MAX_COMPRESSION * 100, Math.round(percent)))
      this.handlers.onCompression(clamped / 100)
    }
    compression.addEventListener('input', () => emitCompression(Number(compression.value)))
    compressionNum.addEventListener('change', () => emitCompression(Number(compressionNum.value)))

    this.root.querySelector('#export-combined')!.addEventListener('click', () => this.handlers.onExport('combined'))
    this.root.querySelector('#export-topo')!.addEventListener('click', () => this.handlers.onExport('topo-only'))
  }

  /** Reflect state into the controls (never fires handlers). */
  sync(state: AppState): void {
    let anyHigh = false
    this.root.querySelectorAll<HTMLElement>('.axis-row').forEach((row) => {
      const axis = Number(row.dataset.axis) as AxisId
      const config = state.axes[axis]
      row.classList.toggle('disabled', !config.enabled)
      row.querySelector<HTMLInputElement>('[data-role="enabled"]')!.checked = config.enabled
      row.querySelector<HTMLInputElement>('[data-role="slider"]')!.value = String(Math.min(config.count, 512))
      row.querySelector<HTMLInputElement>('[data-role="number"]')!.value = String(config.count)
      row.querySelector<HTMLInputElement>('[data-role="color"]')!.value = config.color
      if (config.count > 512) anyHigh = true
    })
    this.root.querySelector('#perf-hint')!.classList.toggle('show', anyHigh)
    const lockBtn = this.root.querySelector<HTMLButtonElement>('#lock-btn')!
    lockBtn.classList.toggle('active', state.locked)
    lockBtn.textContent = state.locked ? '🔒 Axes locked' : '🔓 Lock axes together'
    this.root.querySelector<HTMLInputElement>('#show-mesh')!.checked = state.showSourceMesh

    const percent = Math.round(state.compression * 100)
    this.root.querySelector<HTMLInputElement>('#compression')!.value = String(percent)
    this.root.querySelector<HTMLInputElement>('#compression-num')!.value = String(percent)
  }

  setExportEnabled(enabled: boolean): void {
    this.root.querySelectorAll<HTMLButtonElement>('.export-btn').forEach((b) => (b.disabled = !enabled))
  }

  setStats(data: StatsData): void {
    const statsEl = this.root.querySelector<HTMLElement>('#stats')!
    if (data.sourceTris === null) {
      statsEl.textContent = 'No model loaded.'
      return
    }
    const segLine = data.segments
      .map((s, i) => `${AXIS_NAMES[i as AxisId]} <span class="v">${s === null ? '—' : formatCount(s)}</span>`)
      .join(' · ')
    const ratio =
      data.sourceBytes && data.topoBytes ? ((data.topoBytes / data.sourceBytes) * 100).toFixed(1) + '%' : '—'

    let compressionLine = ''
    if (data.compression > 0) {
      const totalSeg = sumDefined(data.segments)
      const totalKept = sumDefined(data.kept)
      const dropped = totalSeg - totalKept
      const dropPct = totalSeg > 0 ? ((dropped / totalSeg) * 100).toFixed(0) : '0'
      compressionLine = `compression <span class="v">${Math.round(data.compression * 100)}%</span> · kept <span class="v">${formatCount(totalKept)}</span> / ${formatCount(totalSeg)} · dropped <span class="v">${dropPct}%</span><br/>`
    }

    statsEl.innerHTML = `
      source <span class="v">${formatCount(data.sourceTris)}</span> tris · <span class="v">${formatBytes(data.sourceBytes ?? 0)}</span><br/>
      segments ${segLine}<br/>
      ${compressionLine}topography <span class="v">${formatBytes(data.topoBytes)}</span> · <span class="v">${ratio}</span> of source<br/>
      last slice <span class="v">${data.lastSliceMs === null ? '—' : data.lastSliceMs.toFixed(1) + ' ms'}</span>
    `
  }
}

function sumDefined(values: (number | null)[]): number {
  return values.reduce((acc: number, v) => acc + (v ?? 0), 0)
}

function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
