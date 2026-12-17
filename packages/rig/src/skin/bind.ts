/** skin(): binds a scene's meshes to a THREE.Bone tree with computed weights. */

import * as THREE from 'three'
import { gather, outward } from '../measure/soup.js'
import { checkResolution } from '../measure/voxelize.js'
import type { SkeletonBone } from './skeleton.js'
import { boneTree } from '../bone.js'
import type { SkinReport } from './weights.js'
import { computeWeights } from './worker.js'
import { assertTRS } from './rest.js'
import { distributeTwist, Twist } from './twist.js'

/**
 * Binds every mesh under a container `object` (such as a Scene or Group) to a skeleton: the bone tree under a root
 * `THREE.Bone`, attached under `object` in place when unparented, or the skeleton as data, built into bones as
 * CachedRigLoader does (find them with `object.getObjectByName`). Computes weights in a worker from a snapshot of the
 * current pose, which becomes the bind pose, so animation may continue meanwhile; then replaces each mesh with a
 * THREE.SkinnedMesh at the container's root and removes any previous armature, keeping what hangs off it.
 * Blended single-child segments distribute roll at runtime. Exporting the bind pose to glTF preserves the
 * skin, but a standalone glTF player does not run the roll distribution.
 * Resolution = voxels along the longest axis (default 128). Attachments requiring shear fail before anything changes;
 * bake nonuniform scale into the model first.
 */
export async function skin<Name extends string>(
  object: THREE.Object3D,
  skeleton: THREE.Bone | readonly SkeletonBone<Name>[],
  resolution = 128,
): Promise<SkinReport> {
  const root = skeleton instanceof THREE.Bone ? skeleton : boneTree(skeleton)
  return (await bind(object, root, resolution)).report
}

/** Shares scene preparation and binding between direct skinning and the loader's cached solve. */
export async function bind(
  object: THREE.Object3D,
  root: THREE.Bone,
  resolution: number,
  solve = computeWeights,
): Promise<{ report: SkinReport; skeleton: THREE.Skeleton }> {
  if (object instanceof THREE.Mesh) throw new Error('skin() needs a container: add the mesh to a Group or Scene first')
  if (object === root) throw new Error('skin() needs a model container separate from the root bone; use a Group or Scene')
  checkResolution(resolution, 'skin(scene, root, 256)')
  object.updateWorldMatrix(true, false)
  object.updateMatrixWorld(true)
  root.updateWorldMatrix(true, true)
  const bones: THREE.Bone[] = []
  root.traverse((node) => node instanceof THREE.Bone && !(node instanceof Twist) && bones.push(node))
  const newBones = new Set<THREE.Object3D>(bones)
  const oldBones: THREE.Bone[] = []
  object.traverse((node) => node instanceof THREE.Bone && !newBones.has(node) && oldBones.push(node))
  const old = new Set<THREE.Object3D>(oldBones)
  const attachments = oldBones.flatMap((bone) => bone.children.filter((child) => !old.has(child) && !(child instanceof THREE.Mesh)))
  const bindMatrix = object.matrixWorld.clone()
  const worldToModel = bindMatrix.clone().invert()
  const attachable = (child: THREE.Object3D, toModel: THREE.Matrix4) => assertTRS(toModel.clone().multiply(child.matrixWorld),
    `skin(): attaching "${child.name}" would require shear; bake nonuniform scale before skin`)
  // Validate every planned attachment before changing the source scene or replacing geometry.
  for (const child of root.parent ? attachments : [root, ...attachments]) attachable(child, worldToModel)
  if (!root.parent) object.attach(root)
  root.updateWorldMatrix(true, true)
  const soup = gather(object)
  const worldSkeleton = bones.map((bone) => toSkeletonBone(bone, root))
  const inverses = bones.map((bone) => bone.matrixWorld.clone().invert())
  const rest = bones.map((bone) => attachments.includes(bone)
    ? worldToModel.clone().multiply(bone.matrixWorld).toArray()
    : bone.matrix.toArray())
  const pending = new Set<THREE.BufferGeometry>()
  try {
    const prepared = soup.meshes.map((mesh, m) => {
      const geometry = mesh.geometry.clone()
      pending.add(geometry)
      const offset = soup.offsets[m]
      const count = geometry.getAttribute('position').count
      bakedGeometry(geometry, mesh, worldToModel, soup.positions.subarray(offset * 3, (offset + count) * 3))
      const bound = new THREE.SkinnedMesh(geometry, mesh.material)
      bound.name = mesh.name
      bound.userData = { ...mesh.userData }
      bound.morphTargetInfluences = mesh.morphTargetInfluences?.slice()
      bound.morphTargetDictionary = mesh.morphTargetDictionary && { ...mesh.morphTargetDictionary }
      return { mesh, bound, offset, count }
    })
    const { skinIndices, skinWeights, report } = await solve(soup.positions, soup.indices, worldSkeleton, resolution)
    // Animation can continue during the solve; reparent only transforms that still fit Three's TRS.
    object.updateWorldMatrix(true, true)
    const currentWorldToModel = object.matrixWorld.clone().invert()
    for (const child of attachments) {
      child.updateWorldMatrix(true, false)
      attachable(child, currentWorldToModel)
    }
    const three = new THREE.Skeleton(bones, inverses)
    for (const { mesh, bound, offset, count } of prepared) {
      bound.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices.slice(offset * 4, (offset + count) * 4), 4))
      bound.geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights.slice(offset * 4, (offset + count) * 4), 4))
      bound.bind(three, bindMatrix)
      mesh.removeFromParent()
      object.add(bound)
      pending.delete(bound.geometry)
      bound.updateMatrixWorld(true)
    }
    // What hangs off the old armature without being part of it stays, in place.
    for (const child of attachments) object.attach(child)
    for (const bone of oldBones) bone.removeFromParent()
    const names = new Set(bones.map((bone) => bone.name))
    object.traverse((node) => {
      if (!newBones.has(node) && names.has(node.name)) node.name = `${node.name}_source`
    })
    bones.forEach((bone, index) => { bone.userData.rigBindMatrix = rest[index] })
    distributeTwist(three, prepared.map(({ bound }) => bound))
    return { report, skeleton: three }
  } finally {
    for (const geometry of pending) geometry.dispose()
  }
}

/** The root gets no skeleton parent, even when attached under a bone of the old armature. */
function toSkeletonBone(bone: THREE.Bone, root: THREE.Bone): SkeletonBone {
  return {
    name: bone.name,
    parent: bone !== root && bone.parent instanceof THREE.Bone ? bone.parent.name : undefined,
    position: bone.getWorldPosition(new THREE.Vector3()).toArray(),
    pieces: piecesOf(bone),
  }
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
