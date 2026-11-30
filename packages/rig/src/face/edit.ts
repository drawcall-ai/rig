/**
 * A face rig as computeFace() stores it, a glb, and how it is applied: CachedRigLoader applies it on each load without
 * the rigging code.
 */

import * as THREE from 'three'
import { ModelLoader } from '#model'
import type { SkeletonBone } from '../skin/skeleton.js'
import type { Vec3 } from '../vec3.js'
import type { FaceResult } from './contract.js'
import { addParts, type Placement } from './parts/index.js'
import { matches } from './matches.js'
import { repainted, type Paint } from './texture.js'

/** A bone the face rig adds, with its rest orientation in world space, which only the face rig sets. */
interface FaceBone extends SkeletonBone {
  /** A quaternion [x, y, z, w]. */
  readonly rotation: readonly [number, number, number, number]
}

/** A repainted rectangle with its pixels deflated, in base64. */
export type StoredPaint = Omit<Paint, 'data'> & { data: string }

/**
 * The glb's scene extras. Beside them it holds the meshes the face rig adds to the face mesh, in its coordinates:
 * `Face`, the triangles a shape moves or the rig made, with the morph targets, and `Cavity`, the mouth and eye sockets'
 * lining.
 */
export type FaceData = {
  /** The face mesh, by its index among the meshes under the object in traversal order. */
  mesh: number
  /** The face's material, the one over the eyes: its index among the face mesh's materials. */
  material: number
  /** The face mesh's triangles that `Face` replaces, by index, as runs: first, count, first, count... */
  removed: number[]
  /** Rectangles of the face material's map repainted over eyes drawn on it, and of its normal map flattened around them. */
  paint: StoredPaint[]
  normalPaint: StoredPaint[]
  parts: Placement
  /**
   * The bones the face rig adds (FACE_BONES), in world space and without their parent, the head bone, which the load
   * names: the left eye's, the right eye's, the teeth's.
   */
  bones: FaceBone[]
  deviation: Record<string, number>
}

const MOTION = ['', [0]], PAINT = { x: 0, y: 0, width: 0, height: 0, data: '' }
/** FaceData's structure, as matches() reads it: what computeFace() writes in the glb scene's extras. */
const FACE_DATA = {
  mesh: 0,
  material: 0,
  removed: [0],
  paint: [PAINT],
  normalPaint: [PAINT],
  parts: { teeth: [0], tongue: [0], jaw: [MOTION], eyes: [{ at: [0], size: 0, looks: [MOTION] }] },
  bones: [{ name: '', position: [0, 0, 0], rotation: [0, 0, 0, 0] }],
  deviation: { '*': 0 },
}

/** The range a stored normal morph delta is normalized to: the most a component of a difference of unit vectors reaches. */
export const NORMAL_RANGE = 2

/** The stored face rig `bytes` as a scene, its normal morph deltas back at their full size. */
export async function readFace(bytes: Uint8Array): Promise<THREE.Object3D> {
  const { scene } = await new ModelLoader().parseAsync(bytes.slice().buffer, '')
  scene.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return
    const g = node.geometry
    g.morphAttributes.normal = (g.morphAttributes.normal ?? []).map((a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
      const full = new THREE.Float32BufferAttribute(a.count * 3, 3)
      for (let i = 0; i < a.count; i++) full.setXYZ(i, a.getX(i) * NORMAL_RANGE, a.getY(i) * NORMAL_RANGE, a.getZ(i) * NORMAL_RANGE)
      full.name = a.name
      return full
    })
  })
  return scene
}

/** A face applyFace() installed: its result, and the bones to bind it with, by name with the meshes they move. */
export interface AppliedFace extends FaceResult {
  bones: FaceBone[]
  owned: Map<string, THREE.Mesh[]>
}

/**
 * Applies the stored face rig `bytes` to the unskinned object it was computed for, with the teeth, tongue and eyeball
 * `parts`, and returns the bones to skin it with. Eyes painted on the face are painted over in a new map and normal map,
 * which take the old ones' place throughout the object. The old maps are disposed but their images left open, as
 * THREE.Cache may hand the same ImageBitmap to other loads.
 */
export async function applyFace(object: THREE.Object3D, bytes: Uint8Array, parts: THREE.Object3D): Promise<AppliedFace> {
  const scene = await readFace(bytes)
  const data = scene.userData
  if (!matches<FaceData>(data, FACE_DATA)) throw new Error('face: the stored face rig lacks its data')
  const face = scene.getObjectByName('Face'), cavity = scene.getObjectByName('Cavity')
  if (!(face instanceof THREE.Mesh) || !(cavity instanceof THREE.Mesh)) throw new Error('face: the stored face rig lacks its meshes')
  const mesh = meshAt(object, data.mesh)
  const materials = [mesh.material].flat()
  const material = materials[data.material]
  if (!material) throw new Error(`face: mesh "${mesh.name}" has no material ${data.material} for the face`)
  const textures = [['map', data.paint, 'map' in material && material.map], ['normalMap', data.normalPaint, 'normalMap' in material && material.normalMap]] as const
  for (const [key, paint, map] of textures) {
    if (!paint.length) continue
    if (!(map instanceof THREE.Texture)) throw new Error(`face: the face material of "${mesh.name}" has no ${key} to repaint`)
    replaceTexture(object, map, repainted(map, await Promise.all(paint.map(async (p) => {
      const deflated = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0))
      return { ...p, data: new Uint8ClampedArray(await new Response(new Blob([deflated]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()) }
    }))))
    map.dispose()
  }
  const removed = new Set(data.removed.flatMap((first, i) => (i % 2 ? [] : Array.from({ length: data.removed[i + 1] }, (_, k) => first + k))))
  mesh.geometry = subset(mesh.geometry, (t) => !removed.has(t))
  // children in the face's coordinates, like its morph deltas; skinning binds them with the face they touch
  face.material = mesh.material
  const groups: unknown = face.geometry.userData.groups
  if (!matches<{ start: number; count: number; materialIndex: number }[]>(groups, [{ start: 0, count: 0, materialIndex: 0 }])) throw new Error('face: the stored face rig lacks the face\'s material groups')
  for (const { start, count, materialIndex } of groups) face.geometry.addGroup(start, count, materialIndex)
  // dark flesh without a specular sheen, so the lining just behind the lips never catches a grey highlight
  cavity.material = new THREE.MeshLambertMaterial({ color: 0x2c0c0e })
  mesh.add(face, cavity)
  const added = addParts(object, parts, data.parts)
  const shapes = [...new Set([face, cavity, ...added.flat()].flatMap((m) => Object.keys(m.morphTargetDictionary ?? {})))]
  return { shapes, deviation: data.deviation, bones: data.bones, owned: new Map(data.bones.map((bone, i) => [bone.name, added[i]])) }
}

/**
 * The triangles of `geometry` that `keep` passes, given their index, material and corners, in their groups, with only
 * the vertices they use, in their order so runs of them stay runs, and only the morph targets that move those or turn
 * their normals.
 */
export function subset(geometry: THREE.BufferGeometry, keep: (triangle: number, material: number, corners: number[]) => boolean): THREE.BufferGeometry {
  const index = geometry.getIndex()
  const corner = (i: number) => (index ? index.getX(i) : i)
  const out = new THREE.BufferGeometry()
  const corners: number[] = []
  const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: index?.count ?? geometry.getAttribute('position').count, materialIndex: 0 }]
  for (const { start, count, materialIndex = 0 } of groups) {
    const first = corners.length
    for (let t = start; t < start + count; t += 3) {
      const triangle = [corner(t), corner(t + 1), corner(t + 2)]
      if (keep(t / 3, materialIndex, triangle)) corners.push(...triangle)
    }
    if (geometry.groups.length && corners.length > first) out.addGroup(first, corners.length - first, materialIndex)
  }
  const used = [...new Set(corners)].sort((a, b) => a - b)
  const remap = new Int32Array(geometry.getAttribute('position').count)
  used.forEach((v, i) => { remap[v] = i })
  const pick = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const picked = new THREE.BufferAttribute(new Float32Array(used.length * attribute.itemSize), attribute.itemSize)
    picked.name = attribute.name
    used.forEach((v, i) => { for (let k = 0; k < attribute.itemSize; k++) picked.setComponent(i, k, attribute.getComponent(v, k)) })
    return picked
  }
  for (const [name, attribute] of Object.entries(geometry.attributes)) out.setAttribute(name, pick(attribute))
  const { position = [], normal = [] } = geometry.morphAttributes
  const targets = position.map((p, i) => [pick(p), pick(normal[i])]).filter((target) => target.some((a) => a.array.some((x) => x !== 0)))
  if (targets.length) {
    out.morphAttributes.position = targets.map(([p]) => p)
    out.morphAttributes.normal = targets.map(([, n]) => n)
  }
  return out.setIndex(corners.map((v) => remap[v]))
}

/** Puts `to` in every slot of the materials under `object` that holds `from`. */
function replaceTexture(object: THREE.Object3D, from: THREE.Texture, to: THREE.Texture): void {
  object.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return
    for (const material of [node.material].flat()) for (const [slot, value] of Object.entries(material)) {
      if (value !== from) continue
      Object.assign(material, { [slot]: to })
      material.needsUpdate = true
    }
  })
}

/** The mesh at `index` among the meshes under `object` in traversal order, as FaceData.mesh counts. */
function meshAt(object: THREE.Object3D, index: number): THREE.Mesh {
  const mesh = meshes(object)[index]
  if (!mesh) throw new Error(`face: the object has no mesh ${index}`)
  return mesh
}

/** The face mesh, which the face rig reshapes: the mesh under `object` with a vertex nearest the nose tip, in world space. */
export function faceMesh(object: THREE.Object3D, noseTip: Vec3): THREE.Mesh {
  object.updateWorldMatrix(true, true)
  let best: THREE.Mesh | undefined, bestDistance = Infinity
  const tip = new THREE.Vector3(...noseTip), v = new THREE.Vector3()
  for (const mesh of meshes(object)) {
    const position = mesh.geometry.getAttribute('position')
    for (let i = 0; i < position.count; i++) {
      const d = v.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).distanceToSquared(tip)
      if (d < bestDistance) { bestDistance = d; best = mesh }
    }
  }
  if (!best) throw new Error('face: no mesh in the object')
  return best
}

/** The meshes under `object` in traversal order. */
export function meshes(object: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  object.traverse((node) => { if (node instanceof THREE.Mesh) out.push(node) })
  return out
}
