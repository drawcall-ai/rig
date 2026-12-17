import * as THREE from 'three'
import { boneTree } from '../dist/bone.js'
import { bind } from '../dist/skin/bind.js'
import type { Masks } from '../dist/skin/mask.js'
import { computeWeights } from '../dist/skin/worker.js'
import type { SkeletonBone } from '../dist/index.js'

/** Rigs `object` in place as CachedRigLoader does, without the cache, and returns the report. */
export async function rigged(object: THREE.Object3D, skeleton: THREE.Bone | readonly SkeletonBone[], resolution = 128, mask: Masks = {}) {
  const root = skeleton instanceof THREE.Bone ? skeleton : boneTree(skeleton)
  return (await bind(object, root, resolution, computeWeights, mask)).report
}
