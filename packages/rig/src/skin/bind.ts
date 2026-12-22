/** Binds a model's meshes to a bone tree with computed weights: the loader's rigging step. */

import * as THREE from 'three'
import { gather, outward } from '../measure/soup.js'
import type { SkeletonBone } from './skeleton.js'
import { cut, paint, type Masks } from './mask.js'
import type { SkinReport } from './weights.js'
import type { computeWeights } from './worker.js'
import { assertTRS } from './rest.js'
import { distributeTwist, Twist } from './twist.js'

/**
 * Binds every mesh under a container `object` (such as a Scene or Group) to the unparented bone tree under `root`,
 * attached under `object` in place: computes weights in a worker from the current pose, which becomes the bind pose,
 * then replaces each mesh with a THREE.SkinnedMesh at the container's root and removes any previous armature, keeping
 * what hangs off it. Masks are painted in the joints' coordinates, and their hard edges cut the bound geometry.
 * Attachments that would need shear are rejected; bake nonuniform scale into the model first.
 */
export async function bind(
  object: THREE.Object3D,
  root: THREE.Bone,
  resolution: number,
  solve: typeof computeWeights,
  masks: Masks,
): Promise<{ report: SkinReport; skeleton: THREE.Skeleton }> {
  object.updateWorldMatrix(true, false)
  object.updateMatrixWorld(true)
  root.updateWorldMatrix(true, true)
  const bones: THREE.Bone[] = []
  root.traverse((node) => node instanceof THREE.Bone && !(node instanceof Twist) && bones.push(node))
  const oldBones: THREE.Bone[] = []
  object.traverse((node) => node instanceof THREE.Bone && oldBones.push(node))
  const old = new Set<THREE.Object3D>(oldBones)
  const attachments = oldBones.flatMap((bone) => bone.children.filter((child) => !old.has(child) && !(child instanceof THREE.Mesh)))
  const bindMatrix = object.matrixWorld.clone()
  const worldToModel = bindMatrix.clone().invert()
  // three's TRS transforms cannot hold shear, so reject it rather than reparent into a different shape
  for (const child of [root, ...attachments]) {
    assertTRS(worldToModel.clone().multiply(child.matrixWorld), `attaching "${child.name}" would require shear; bake nonuniform scale into the model first`)
  }
  object.attach(root)
  root.updateWorldMatrix(true, true)
  const gathered = gather(object)
  const worldSkeleton = bones.map((bone) => toSkeletonBone(bone, root))
  const soup = cut(gathered.positions, gathered.indices, gathered.offsets, paint(masks, gathered.positions))
  const inverses = bones.map((bone) => bone.matrixWorld.clone().invert())
  const rest = bones.map((bone) => bone.matrix.toArray())
  const prepared = gathered.meshes.map((mesh, m) => {
    const geometry = mesh.geometry.clone()
    const offset = soup.offsets[m]
    const count = soup.sources[m].length
    const corners = soup.indices.subarray(gathered.triangles[m] * 3, gathered.triangles[m + 1] * 3)
    withCopies(geometry, soup.sources[m], corners, offset, mesh.matrixWorld.determinant() < 0)
    bakedGeometry(geometry, mesh, worldToModel, soup.positions.subarray(offset * 3, (offset + count) * 3))
    const bound = new THREE.SkinnedMesh(geometry, mesh.material)
    bound.name = mesh.name
    bound.userData = { ...mesh.userData }
    bound.morphTargetInfluences = mesh.morphTargetInfluences?.slice()
    bound.morphTargetDictionary = mesh.morphTargetDictionary && { ...mesh.morphTargetDictionary }
    return { mesh, bound, offset, count }
  })
  const { skinIndices, skinWeights, report } = await solve(soup.positions, soup.indices, worldSkeleton, resolution, { masks, painted: soup.painted, copies: soup.copies })
  const three = new THREE.Skeleton(bones, inverses)
  for (const { mesh, bound, offset, count } of prepared) {
    bound.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices.slice(offset * 4, (offset + count) * 4), 4))
    bound.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights.slice(offset * 4, (offset + count) * 4), 4))
    bound.bind(three, bindMatrix)
    mesh.removeFromParent()
    object.add(bound)
    bound.updateMatrixWorld(true)
  }
  // What hangs off the old armature without being part of it stays, in place.
  for (const child of attachments) object.attach(child)
  for (const bone of oldBones) bone.removeFromParent()
  const names = new Set(bones.map((bone) => bone.name))
  const own = new Set<THREE.Object3D>(bones)
  object.traverse((node) => {
    if (!own.has(node) && names.has(node.name)) node.name = `${node.name}_source`
  })
  bones.forEach((bone, index) => { bone.userData.rigBindMatrix = rest[index] })
  distributeTwist(three, prepared.map(({ bound }) => bound))
  return { report, skeleton: three }
}

function toSkeletonBone(bone: THREE.Bone, root: THREE.Bone): SkeletonBone {
  return {
    name: bone.name,
    parent: bone !== root && bone.parent instanceof THREE.Bone ? bone.parent.name : undefined,
    position: bone.getWorldPosition(new THREE.Vector3()).toArray(),
    pieces: piecesOf(bone),
    mask: maskOf(bone),
    falloff: falloffOf(bone),
  }
}

/** bone.userData.mask, which boneTree() copies from the skeleton. */
function maskOf(bone: THREE.Bone): string | undefined {
  const value: unknown = bone.userData.mask
  if (value === undefined || typeof value === 'string') return value
  throw new Error(`bone "${bone.name}".userData.mask must be a mask name, got ${JSON.stringify(value)}`)
}

/** bone.userData.falloff, which boneTree() copies from the skeleton. */
function falloffOf(bone: THREE.Bone): number | undefined {
  const value: unknown = bone.userData.falloff
  if (value === undefined || typeof value === 'number') return value
  throw new Error(`bone "${bone.name}".userData.falloff must be a number, got ${JSON.stringify(value)}`)
}

/**
 * Rebuilds a geometry to the cut soup's vertices: `sources` names the original vertex each one copies, and
 * `corners` (soup indices from `offset`) its triangles, in gather()'s corner order.
 */
function withCopies(geometry: THREE.BufferGeometry, sources: Int32Array, corners: Uint32Array, offset: number, mirrored: boolean): void {
  if (sources.length === geometry.getAttribute('position').count) return
  const copy = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const result = new THREE.BufferAttribute(sameKind(attribute.array, sources.length * attribute.itemSize), attribute.itemSize, attribute.normalized)
    for (const [v, source] of sources.entries()) {
      for (let c = 0; c < attribute.itemSize; c++) result.setComponent(v, c, attribute.getComponent(source, c))
    }
    return result
  }
  for (const [name, attribute] of Object.entries(geometry.attributes)) geometry.setAttribute(name, copy(attribute))
  for (const name of ['position', 'normal', 'color'] as const) {
    const deltas = geometry.morphAttributes[name]
    if (deltas) geometry.morphAttributes[name] = deltas.map(copy)
  }
  const index = new Uint32Array(corners.length)
  for (let i = 0; i < corners.length; i++) index[outward(i, mirrored)] = corners[i] - offset
  geometry.setIndex(new THREE.BufferAttribute(index, 1))
}

const typedArrays = [Float32Array, Float64Array, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array]

/** An empty array of the same kind, so normalized integer attributes keep their encoding. */
function sameKind(array: THREE.TypedArray, length: number): THREE.TypedArray {
  const Kind = typedArrays.find((kind) => array instanceof kind)
  if (!Kind) throw new Error(`cannot copy a ${array.constructor.name} vertex attribute`)
  return new Kind(length)
}

/** bone.userData.pieces, checked: set by the caller, so anything can be there. */
function piecesOf(bone: THREE.Bone): number[] | undefined {
  const value: unknown = bone.userData.pieces
  if (value === undefined) return undefined
  if (Array.isArray(value) && value.every((index): index is number => Number.isInteger(index) && index >= 0)) return value
  throw new Error(`bone "${bone.name}".userData.pieces must be an array of piece indices, got ${JSON.stringify(value)}`)
}

/** Positions, normals and morph deltas baked into the destination model root's coordinates. */
function bakedGeometry(geometry: THREE.BufferGeometry, mesh: THREE.Mesh, worldToModel: THREE.Matrix4, positions: Float32Array): void {
  geometry.deleteAttribute('skinIndex')
  geometry.deleteAttribute('skinWeight')
  const transform = new THREE.Matrix4().multiplyMatrices(worldToModel, mesh.matrixWorld)
  const position = geometry.getAttribute('position')
  const baked = new Float32Array(position.count * 3)
  const v = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    v.fromArray(positions, i * 3).applyMatrix4(worldToModel).toArray(baked, i * 3)
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(baked, 3))
  const linear = new THREE.Matrix3().setFromMatrix4(transform)
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(transform)
  const bake = (attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, matrix: THREE.Matrix3, unit: boolean) => {
    const out = new Float32Array(attribute.count * 3)
    for (let i = 0; i < attribute.count; i++) {
      v.fromBufferAttribute(attribute, i).applyMatrix3(matrix)
      if (unit) v.normalize()
      v.toArray(out, i * 3)
    }
    return new THREE.BufferAttribute(out, 3)
  }
  const normal = geometry.getAttribute('normal')
  if (normal) geometry.setAttribute('normal', bake(normal, normalMatrix, true))
  const morphs = geometry.morphAttributes
  if (morphs.position) morphs.position = morphs.position.map((delta) => bake(delta, linear, false))
  // a normal delta scales with its normal, which baking keeps unit
  const unit = normalMatrix.clone().multiplyScalar(1 / Math.cbrt(Math.abs(normalMatrix.determinant())))
  if (morphs.normal) morphs.normal = morphs.normal.map((delta) => bake(delta, unit, false))
  // A mirroring transform flips the winding once baked
  const index = geometry.getIndex()
  if (index && transform.determinant() < 0) {
    const flipped = Array.from({ length: index.count }, (_, i) => index.getX(outward(i, true)))
    geometry.setIndex(flipped)
  }
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
}
