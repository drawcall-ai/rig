import * as THREE from 'three'
import type { Vec3 } from './vec3.js'
import { resolveSkeleton, type SkeletonBone } from './skin/skeleton.js'

/**
 * A THREE.Bone named `name` with its joint at `world` (world space), attached under `parent` if given
 * (parent.attach keeps the world position).
 */
export function bone(name: string, world: Vec3, parent?: THREE.Bone): THREE.Bone {
  const b = new THREE.Bone()
  b.name = name
  b.position.set(...world)
  parent?.attach(b)
  return b
}

/**
 * The root of the bone tree a serialized skeleton describes, ready for bind(): one bone() per entry at its absolute
 * position, linked by parent name, with copies of its `pieces`, `mask` and `falloff` in `userData`. Validates the skeleton and
 * requires exactly one root.
 */
export function boneTree(skeleton: readonly SkeletonBone[]): THREE.Bone {
  const resolved = resolveSkeleton(skeleton)
  const roots = resolved.filter((entry) => entry.parentIndex < 0)
  if (roots.length !== 1) throw new Error(`skeleton must have exactly one root, got ${roots.length}`)
  const built = skeleton.map((entry) => {
    const result = bone(entry.name, entry.position)
    if (entry.pieces) result.userData.pieces = entry.pieces.slice()
    if (entry.mask !== undefined) result.userData.mask = entry.mask
    if (entry.falloff !== undefined) result.userData.falloff = entry.falloff
    return result
  })
  resolved.forEach((entry, index) => {
    if (entry.parentIndex >= 0) built[entry.parentIndex].attach(built[index])
  })
  return built[resolved.indexOf(roots[0])]
}
