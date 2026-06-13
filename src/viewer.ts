import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { AXIS_NAMES, type AxisId } from './state'

export class Viewer {
  readonly renderer: THREE.WebGLRenderer
  readonly scene = new THREE.Scene()
  readonly topoGroup = new THREE.Group()

  private camera: THREE.PerspectiveCamera
  private controls: OrbitControls
  private container: HTMLElement
  private model: THREE.Object3D | null = null
  private axisLines: (THREE.LineSegments | null)[] = [null, null, null]
  private materialBackup = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private ghostMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.07,
    depthWrite: false,
  })

  constructor(container: HTMLElement) {
    this.container = container
    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    container.prepend(this.renderer.domElement)

    this.scene.background = new THREE.Color(0x0c0c0c)
    this.topoGroup.name = 'Topography'
    this.topoGroup.userData.khrNodeVisibility = true
    this.scene.add(this.topoGroup)

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100)
    this.camera.position.set(2, 1.5, 2.5)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true

    new ResizeObserver(() => this.resize()).observe(container)
    this.resize()

    this.renderer.setAnimationLoop(() => {
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
    })
  }

  private resize(): void {
    const w = this.container.clientWidth || 1
    const h = this.container.clientHeight || 1
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  /** Replaces the current model and applies the ghost display material. */
  setModel(object: THREE.Object3D, visible: boolean): void {
    this.clearModel()
    this.model = object
    this.materialBackup.clear()
    object.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh
        this.materialBackup.set(mesh, mesh.material)
        mesh.material = this.ghostMaterial
      }
    })
    object.visible = visible
    this.scene.add(object)
    this.frame(object)
  }

  getModel(): THREE.Object3D | null {
    return this.model
  }

  /**
   * Swap the display ghost material for the originals (for export) and back.
   */
  useOriginalMaterials(original: boolean): void {
    for (const [mesh, material] of this.materialBackup) {
      mesh.material = original ? material : this.ghostMaterial
    }
  }

  setModelVisible(visible: boolean): void {
    if (this.model) this.model.visible = visible
  }

  setTopography(axis: AxisId, positions: Float32Array, color: string, visible: boolean): void {
    this.disposeAxis(axis)
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = new THREE.LineBasicMaterial({ color: new THREE.Color(color) })
    material.userData.unlit = true
    const lines = new THREE.LineSegments(geometry, material)
    lines.name = `Topography_${AXIS_NAMES[axis]}`
    lines.visible = visible
    this.axisLines[axis] = lines
    this.topoGroup.add(lines)
  }

  setAxisVisible(axis: AxisId, visible: boolean): void {
    const lines = this.axisLines[axis]
    if (lines) lines.visible = visible
  }

  setAxisColor(axis: AxisId, color: string): void {
    const lines = this.axisLines[axis]
    if (lines) (lines.material as THREE.LineBasicMaterial).color.set(color)
  }

  /** Topography group with hidden axes pruned, for export. */
  visibleTopography(): THREE.Group {
    const group = new THREE.Group()
    group.name = 'Topography'
    group.userData.khrNodeVisibility = true
    for (const lines of this.axisLines) {
      if (lines?.visible) group.add(lines.clone())
    }
    return group
  }

  hasTopography(): boolean {
    return this.axisLines.some((l) => l !== null && l.visible)
  }

  private frame(object: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(object)
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3())
    const size = box.getSize(new THREE.Vector3()).length()

    this.camera.near = size / 1000
    this.camera.far = size * 20
    this.camera.updateProjectionMatrix()
    this.camera.position.copy(center).add(new THREE.Vector3(0.7, 0.5, 1).normalize().multiplyScalar(size * 1.1))
    this.controls.target.copy(center)
    this.controls.update()
  }

  private disposeAxis(axis: AxisId): void {
    const lines = this.axisLines[axis]
    if (!lines) return
    this.topoGroup.remove(lines)
    lines.geometry.dispose()
    ;(lines.material as THREE.Material).dispose()
    this.axisLines[axis] = null
  }

  private clearModel(): void {
    if (this.model) {
      this.scene.remove(this.model)
      this.model = null
    }
    this.materialBackup.clear()
    for (const axis of [0, 1, 2] as AxisId[]) this.disposeAxis(axis)
  }
}
