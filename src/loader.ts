import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'

const DRACO_DECODER_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.7/'
const KTX2_TRANSCODER_PATH = 'https://cdn.jsdelivr.net/npm/three@0.182.0/examples/jsm/libs/basis/'

let loader: GLTFLoader | null = null

function getLoader(renderer: THREE.WebGLRenderer): GLTFLoader {
  if (loader) return loader
  loader = new GLTFLoader()
  const draco = new DRACOLoader()
  draco.setDecoderPath(DRACO_DECODER_PATH)
  loader.setDRACOLoader(draco)
  loader.setMeshoptDecoder(MeshoptDecoder)
  const ktx2 = new KTX2Loader()
  ktx2.setTranscoderPath(KTX2_TRANSCODER_PATH)
  ktx2.detectSupport(renderer)
  loader.setKTX2Loader(ktx2)
  return loader
}

export async function loadGLB(buffer: ArrayBuffer, renderer: THREE.WebGLRenderer): Promise<THREE.Group> {
  const gltf = await getLoader(renderer).parseAsync(buffer, '')
  return gltf.scene
}

/** Procedural fallback so visitors without a GLB on hand can try the demo. */
export function createSampleModel(): THREE.Group {
  const group = new THREE.Group()
  group.name = 'Sample'
  const geometry = new THREE.TorusKnotGeometry(1, 0.38, 384, 64)
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x999999 }))
  mesh.name = 'SampleTorusKnot'
  group.add(mesh)
  return group
}
