/** The teeth, tongue and eyeballs a face rig adds: FaceOptions.parts placed where computeFace() put them, with the shapes that move them. */

import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { ModelLoader } from '#model'

/** A rigid motion of the parts under a shape: its name and matrix's elements. */
type Motion = [string, number[]]

/** Where computeFace() puts the parts; matrices as their elements, in the object's coordinates. */
export interface Placement {
  /**
   * From the parts' coordinates to the mouth for the teeth and for the tongue, and the motions of the lower teeth and
   * tongue under each jaw shape.
   */
  teeth: number[]
  tongue: number[]
  jaw: Motion[]
  /**
   * Left, then right: from the parts' coordinates to the eye, its radius over a human eyeball's, and the motions of the
   * eyeball under its eyeLook shapes.
   */
  eyes: { at: number[]; size: number; looks: Motion[] }[]
}

/** Throws unless `parts` has every node the face rig places, so custom parts fail before the face is rigged. */
export function checkParts(parts: THREE.Object3D) {
  const missing = ['TeethUpper', 'TeethLower', 'Tongue', 'Eye'].filter((name) => !parts.getObjectByName(name))
  if (missing.length) throw new Error(`face: the parts have no ${missing.join(', ')}; see FaceOptions.parts`)
}

/** A human eyeball's radius in meters. */
export const EYEBALL = 0.0124

/** The packaged eyeball's iris, a human one, as the angle it spans from the gaze: 7.38 mm on a ball of 12.4 mm. */
const IRIS = Math.asin(0.00738 / EYEBALL)

/** The packaged parts, which FaceOptions.parts replaces. */
export async function defaultParts(): Promise<THREE.Object3D> {
  return (await new ModelLoader().loadAsync(new URL('../../../assets/parts.glb', import.meta.url).href)).scene
}

/**
 * Adds the parts under `parts` to `object` as `placement` says and returns their meshes per face bone (FACE_BONES order):
 * each eye's, then the mouth's.
 */
export function addParts(object: THREE.Object3D, parts: THREE.Object3D, placement: Placement): THREE.Mesh[][] {
  parts.updateMatrixWorld(true)
  const toParts = parts.matrixWorld.clone().invert()
  const matrix = (elements: number[]) => new THREE.Matrix4().fromArray(elements)
  const add = (name: string, part: string, at: number[], motions: Motion[], size = 1) => {
    const node = parts.getObjectByName(part)
    if (!node) throw new Error(`face: the parts have no ${part}`)
    const meshes: THREE.Mesh[] = []
    node.traverse((child) => { if (child instanceof THREE.Mesh) meshes.push(child) })
    const geometries = meshes.map((mesh) => placed(mesh, toParts, matrix(at), size))
    const merged = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries, true)
    if (!merged) throw new Error(`face: the meshes of the parts' ${part} do not share their attributes`)
    bakeRigid(merged, motions.map(([shape, elements]) => [shape, matrix(elements)]))
    const materials = meshes.map((mesh) => mesh.material)
    const mesh = new THREE.Mesh(merged, materials.length === 1 ? materials[0] : materials.flat())
    mesh.name = name
    object.add(mesh)
    return mesh
  }
  const { teeth, tongue, jaw, eyes } = placement
  return [
    ...eyes.map(({ at, size, looks }, i) => [add(i ? 'EyeRight' : 'EyeLeft', 'Eye', at, looks, size)]),
    [add('TeethUpper', 'TeethUpper', teeth, []), add('TeethLower', 'TeethLower', teeth, jaw), add('Tongue', 'Tongue', tongue, jaw)],
  ]
}

/**
 * Bends the eyeball `g`, about the origin gazing +Z, for an eye `size` times a human one: what lies within IRIS of the
 * gaze keeps its human size, and the rest stretches over the ball. Normals point out of the ball.
 */
function bend(g: THREE.BufferGeometry, size: number): void {
  const edge = Math.asin(Math.sin(IRIS) / size)
  const p = g.getAttribute('position'), n = g.getAttribute('normal')
  const v = new THREE.Vector3()
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i)
    const r = v.length(), across = Math.hypot(v.x, v.y)
    const a = Math.atan2(across, v.z)
    const b = a < IRIS ? Math.asin(Math.sin(a) / size) : edge + (a - IRIS) * (Math.PI - edge) / (Math.PI - IRIS)
    const s = across && r * Math.sin(b) / across
    v.set(v.x * s, v.y * s, r * Math.cos(b))
    p.setXYZ(i, v.x, v.y, v.z)
    n.setXYZ(i, v.x / r, v.y / r, v.z / r)
  }
}

/**
 * A float copy of the geometry of `mesh`, morph deltas too, named as the mesh names them (glTF parts may come quantized
 * or interleaved), moved into the parts' coordinates by `toParts`, bent for an eye `size` times a human one, and moved
 * by `at`.
 */
function placed(mesh: THREE.Mesh, toParts: THREE.Matrix4, at: THREE.Matrix4, size: number): THREE.BufferGeometry {
  const g = mesh.geometry
  if (Object.keys(g.morphAttributes).length && !g.morphTargetsRelative) throw new Error('face: the parts\' morph targets must be relative, as glTF\'s are')
  const out = new THREE.BufferGeometry()
  const float = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const copy = new THREE.BufferAttribute(Float32Array.from({ length: a.count * a.itemSize }, (_, i) => a.getComponent(Math.floor(i / a.itemSize), i % a.itemSize)), a.itemSize)
    copy.name = a.name
    return copy
  }
  for (const [name, a] of Object.entries(g.attributes)) out.setAttribute(name, float(a))
  const positions = g.morphAttributes.position?.map(float) ?? [], normals = g.morphAttributes.normal?.map(float) ?? []
  for (const [name, i] of Object.entries(mesh.morphTargetDictionary ?? {})) for (const d of [positions[i], normals[i]]) if (d) d.name = name
  out.morphTargetsRelative = g.morphTargetsRelative
  out.setIndex(g.getIndex()?.clone() ?? null)
  for (const { start, count, materialIndex } of g.groups) out.addGroup(start, count, materialIndex)
  if (!out.hasAttribute('normal')) out.computeVertexNormals()
  const move = (m: THREE.Matrix4) => {
    out.applyMatrix4(m)
    const normal = new THREE.Matrix3().getNormalMatrix(m)
    // a delta scales with its base normal, which applyMatrix4() keeps unit
    normal.multiplyScalar(1 / Math.cbrt(Math.abs(normal.determinant())))
    for (const d of positions) d.applyMatrix3(new THREE.Matrix3().setFromMatrix4(m))
    for (const d of normals) d.applyMatrix3(normal)
  }
  move(toParts.clone().multiply(mesh.matrixWorld))
  if (size !== 1) bend(out, size)
  move(at)
  if (positions.length) out.morphAttributes.position = positions
  if (normals.length) out.morphAttributes.normal = normals
  return out
}

/** Appends one morph target per shape moving `g` rigidly by that shape's matrix. */
function bakeRigid(g: THREE.BufferGeometry, motions: [string, THREE.Matrix4][]): void {
  // an empty list of targets would still make three compile morphing in
  if (!motions.length) return
  const p = g.getAttribute('position'), n = g.getAttribute('normal')
  const v = new THREE.Vector3(), w = new THREE.Vector3()
  const deltas = (a: typeof p, move: (v: THREE.Vector3) => THREE.Vector3, name: string) => {
    const d = new Float32Array(a.count * 3)
    for (let i = 0; i < a.count; i++) move(v.fromBufferAttribute(a, i)).sub(w.fromBufferAttribute(a, i)).toArray(d, i * 3)
    const delta = new THREE.BufferAttribute(d, 3)
    delta.name = name
    return delta
  }
  const { position = [], normal = position.map((d) => new THREE.BufferAttribute(new Float32Array(d.array.length), 3)) } = g.morphAttributes
  g.morphAttributes.position = [...position, ...motions.map(([name, m]) => deltas(p, (x) => x.applyMatrix4(m), name))]
  g.morphAttributes.normal = [...normal, ...motions.map(([name, m]) => {
    const turn = new THREE.Matrix3().setFromMatrix4(m)
    return deltas(n, (x) => x.applyMatrix3(turn), name)
  })]
  g.morphTargetsRelative = true
}
