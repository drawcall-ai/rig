/**
 * A computed face rig as the glb applyFace() reads, compressed with meshopt. Normals and morph deltas are 16-bit
 * (KHR_mesh_quantization): a delta's step is under a micrometer on a human head. Positions stay exact.
 */

import type * as THREE from 'three'
import { Accessor, Document, WebIO } from '@gltf-transform/core'
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { MeshoptEncoder } from 'meshoptimizer/encoder'
import { NORMAL_RANGE, type FaceData, type StoredPaint } from '../edit.js'
import type { Paint } from '../texture.js'

const SEMANTICS: Record<string, string> = { position: 'POSITION', normal: 'NORMAL', tangent: 'TANGENT', color: 'COLOR_0', uv: 'TEXCOORD_0', uv1: 'TEXCOORD_1', uv2: 'TEXCOORD_2', uv3: 'TEXCOORD_3' }
const TYPES = [undefined, Accessor.Type.SCALAR, Accessor.Type.VEC2, Accessor.Type.VEC3, Accessor.Type.VEC4]

/** `meshes`, by name, with `data` as the scene's extras. */
export async function encode(meshes: Record<string, THREE.BufferGeometry>, data: FaceData): Promise<Uint8Array<ArrayBuffer>> {
  const doc = new Document()
  const buffer = doc.createBuffer()
  const scene = doc.createScene().setExtras({ ...data })
  const accessor = (array: Float32Array | Int16Array | Uint32Array, size: number) => {
    const type = TYPES[size]
    if (!type) throw new Error(`face: cannot store attributes of ${size} components`)
    return doc.createAccessor().setBuffer(buffer).setType(type).setArray(array).setNormalized(array instanceof Int16Array)
  }
  /** Normalized to `range` in 16 bits; readFace() scales normal deltas back from NORMAL_RANGE. */
  const short = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, range: number) => accessor(Int16Array.from(a.array, (x) => Math.round(Math.max(-1, Math.min(1, x / range)) * 32767)), 3)
  for (const [name, g] of Object.entries(meshes)) {
    const { position = [], normal = [] } = g.morphAttributes
    // the node's scale, a power of two so positions divide by it exactly, fits the largest delta
    let largest = 2 ** -20
    for (const d of position) for (const x of d.array) largest = Math.max(largest, Math.abs(x))
    const scale = 2 ** Math.ceil(Math.log2(largest))
    const index = g.getIndex()
    if (!index) throw new Error('face: cannot store a geometry without an index')
    const primitive = doc.createPrimitive().setIndices(accessor(Uint32Array.from(index.array), 1)).setExtras({ groups: g.groups })
    for (const [attribute, a] of Object.entries(g.attributes)) {
      const semantic = SEMANTICS[attribute]
      if (!semantic) throw new Error(`face: cannot store attribute "${attribute}"`)
      primitive.setAttribute(semantic, attribute === 'normal' ? short(a, 1) : accessor(Float32Array.from(a.array, (x) => (attribute === 'position' ? x / scale : x)), a.itemSize))
    }
    position.forEach((d, i) => primitive.addTarget(doc.createPrimitiveTarget(d.name).setAttribute('POSITION', short(d, scale)).setAttribute('NORMAL', short(normal[i], NORMAL_RANGE))))
    const mesh = doc.createMesh(name).addPrimitive(primitive)
    scene.addChild(doc.createNode(name).setMesh(mesh).setScale([scale, scale, scale]))
  }
  doc.createExtension(KHRMeshQuantization).setRequired(true)
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  await MeshoptEncoder.ready
  return new WebIO().registerExtensions([KHRMeshQuantization, EXTMeshoptCompression]).registerDependencies({ 'meshopt.encoder': MeshoptEncoder }).writeBinary(doc)
}

/** `paint` with its pixels deflated, in base64. */
export function packed(paint: Paint[]): Promise<StoredPaint[]> {
  return Promise.all(paint.map(async (p) => {
    const deflated = new Uint8Array(await new Response(new Blob([p.data]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
    return { ...p, data: btoa(Array.from(deflated, (b) => String.fromCharCode(b)).join('')) }
  }))
}
