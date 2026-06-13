import * as THREE from 'three'
import { GLTFExporter, type GLTFExporterPlugin } from 'three/addons/exporters/GLTFExporter.js'

interface GLTFWriterLike {
  extensionsUsed: Record<string, boolean>
}

/**
 * Marks nodes carrying `userData.khrNodeVisibility` with the ratified
 * KHR_node_visibility extension so viewers expose the layer as toggleable.
 * Listed in extensionsUsed (not required): unaware viewers simply render it.
 */
function nodeVisibilityPlugin(writer: GLTFWriterLike): GLTFExporterPlugin {
  const name = 'KHR_node_visibility'
  return {
    writeNode(object: THREE.Object3D, nodeDef: { extensions?: Record<string, unknown> }) {
      if (object.userData?.khrNodeVisibility === undefined) return
      nodeDef.extensions = nodeDef.extensions ?? {}
      nodeDef.extensions[name] = { visible: !!object.userData.khrNodeVisibility }
      writer.extensionsUsed[name] = true
    },
  } as GLTFExporterPlugin
}

/**
 * Marks topography line materials (`userData.unlit`) as KHR_materials_unlit —
 * lines have no meaningful normals, so unlit renders identically everywhere.
 */
function unlitPlugin(writer: GLTFWriterLike): GLTFExporterPlugin {
  const name = 'KHR_materials_unlit'
  return {
    async writeMaterialAsync(material: THREE.Material, materialDef: Record<string, any>) {
      if (!material.userData?.unlit) return
      materialDef.extensions = materialDef.extensions ?? {}
      materialDef.extensions[name] = {}
      materialDef.pbrMetallicRoughness = materialDef.pbrMetallicRoughness ?? {}
      materialDef.pbrMetallicRoughness.metallicFactor = 0
      materialDef.pbrMetallicRoughness.roughnessFactor = 0.9
      writer.extensionsUsed[name] = true
    },
  } as GLTFExporterPlugin
}

export async function exportGLB(objects: THREE.Object3D[], fileName: string): Promise<void> {
  const exporter = new GLTFExporter()
  exporter.register(nodeVisibilityPlugin as (writer: unknown) => GLTFExporterPlugin)
  exporter.register(unlitPlugin as (writer: unknown) => GLTFExporterPlugin)

  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      objects,
      (result) => resolve(result as ArrayBuffer),
      (error) => reject(error),
      { binary: true },
    )
  })

  const blob = new Blob([buffer], { type: 'model/gltf-binary' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  URL.revokeObjectURL(url)
}
