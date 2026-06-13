import * as THREE from 'three'

export interface MergedGeometry {
  positions: Float32Array
  index: Uint32Array
  triCount: number
  vertexCount: number
  bytes: number
}

/**
 * Collapse every mesh in the scene into one indexed triangle soup with world
 * transforms baked in. Skinned meshes contribute their bind pose; points and
 * line primitives are ignored.
 */
export function mergeSceneGeometry(root: THREE.Object3D): MergedGeometry | null {
  root.updateMatrixWorld(true)

  const meshes: THREE.Mesh[] = []
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh
      if (mesh.geometry.getAttribute('position')) meshes.push(mesh)
    }
  })
  if (meshes.length === 0) return null

  let vertexTotal = 0
  let indexTotal = 0
  for (const mesh of meshes) {
    const geom = mesh.geometry
    vertexTotal += geom.getAttribute('position').count
    indexTotal += geom.index ? geom.index.count : geom.getAttribute('position').count
  }

  const positions = new Float32Array(vertexTotal * 3)
  const index = new Uint32Array(indexTotal)
  const v = new THREE.Vector3()

  let vOffset = 0
  let iOffset = 0
  for (const mesh of meshes) {
    const geom = mesh.geometry
    const pos = geom.getAttribute('position')
    const matrix = mesh.matrixWorld

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(matrix)
      const o = (vOffset + i) * 3
      positions[o] = v.x
      positions[o + 1] = v.y
      positions[o + 2] = v.z
    }

    if (geom.index) {
      for (let i = 0; i < geom.index.count; i++) {
        index[iOffset + i] = geom.index.getX(i) + vOffset
      }
      iOffset += geom.index.count
    } else {
      for (let i = 0; i < pos.count; i++) {
        index[iOffset + i] = vOffset + i
      }
      iOffset += pos.count
    }
    vOffset += pos.count
  }

  return {
    positions,
    index,
    triCount: indexTotal / 3,
    vertexCount: vertexTotal,
    bytes: positions.byteLength + index.byteLength,
  }
}
