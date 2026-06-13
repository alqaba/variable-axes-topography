export type AxisId = 0 | 1 | 2

export interface AxisConfig {
  enabled: boolean
  count: number
  color: string
}

export interface AppState {
  axes: AxisConfig[]
  locked: boolean
  showSourceMesh: boolean
}

export const AXIS_NAMES = ['X', 'Y', 'Z'] as const
export const DEFAULT_COLORS = ['#ff4444', '#44cc66', '#4488ff']
export const SLIDER_MAX = 512
export const INPUT_MAX = 2048
export const COUNT_MIN = 1
export const DEFAULT_COUNT = 64

export function createDefaultState(): AppState {
  return {
    axes: DEFAULT_COLORS.map((color) => ({ enabled: true, count: DEFAULT_COUNT, color })),
    locked: false,
    showSourceMesh: false,
  }
}

export function clampCount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_COUNT
  return Math.max(COUNT_MIN, Math.min(INPUT_MAX, Math.round(value)))
}
