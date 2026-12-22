/**
 * Skeleton input: a flat list of named bones at absolute positions, linked by parent
 * name. A bone with a child bone and no pieces deforms: its segment from its
 * joint to its first child's joint attracts skin weights.
 */

import { distance, type Vec3 } from '../vec3.js'
import { MAX_BONES, type BoneLine } from './solve.js'

/** One bone of a skeleton. */
export interface SkeletonBone {
  readonly name: string
  /** Name of the parent bone; omit for a root. */
  readonly parent?: string
  /** Absolute joint position, including children. CachedRigLoader interprets it in world space. */
  readonly position: Vec3
  /**
   * Rigid attachments: indices of separate mesh pieces (see pieces()) bound 100% to this bone,
   * e.g. glasses, a helmet, armor plates, a prop. A bone with pieces drives only them.
   * An empty array makes a non-deforming grouping joint. Assign each piece to only one bone.
   * A fully rigid skeleton needs assignments covering every model piece; it needs no end bones.
   */
  readonly pieces?: readonly number[]
  /**
   * Starts a chain that deforms only the vertices painted into this mask (see the loader's `mask`), such as
   * skirt bones. Descendants inherit it. The chain's parent is its anchor: painted vertices blend between it
   * and the chain, and every other vertex ignores the chain.
   */
  readonly mask?: string
  /**
   * How far, in model units, other bones blend into the part of the solid nearest this bone; deeper in, it follows
   * this bone alone. It only narrows the solver's own blend, and less than a voxel acts as 0.
   */
  readonly falloff?: number
}

export interface ResolvedBone extends SkeletonBone {
  parentIndex: number
  children: number[]
  /** End of the segment: the first child's joint (the joint itself for a leaf). */
  tail: Vec3
  /** Attracts weights along its segment; false for end bones and bones with pieces. */
  deform: boolean
  /** Own or inherited mask; undefined for the body. */
  inMask: string | undefined
}

/** Validates the bones and resolves parents, children, segment ends and which bones deform. */
export function resolveSkeleton(bones: readonly SkeletonBone[]): ResolvedBone[] {
  if (bones.length > MAX_BONES) throw new Error(`skeleton has ${bones.length} bones, max ${MAX_BONES}`)

  const indexOf = new Map<string, number>()
  for (const [i, bone] of bones.entries()) {
    if (bone.name === '') throw new Error(`bones[${i}] has no name`)
    // three.js (and other animation systems) reserve these in property paths and rename such nodes
    if (/[\s.:/\[\]]/.test(bone.name)) {
      throw new Error(`bone name "${bone.name}" contains whitespace or one of . : / [ ]; use e.g. "arm_L"`)
    }
    if (indexOf.has(bone.name)) throw new Error(`duplicate bone name "${bone.name}"`)
    indexOf.set(bone.name, i)
    assertVec3(bone.position, `bone "${bone.name}".position`)
  }

  const parentIndices = bones.map((bone) => {
    if (bone.parent === undefined) return -1
    const index = indexOf.get(bone.parent)
    if (index === undefined) throw new Error(`bone "${bone.name}" has unknown parent "${bone.parent}"`)
    return index
  })
  parentIndices.forEach((_, i) => {
    for (let j = i, steps = 0; j >= 0; j = parentIndices[j], steps++) {
      if (steps > bones.length) throw new Error(`bone "${bones[i].name}" is part of a parent cycle`)
    }
  })

  const children = bones.map((): number[] => [])
  parentIndices.forEach((parent, i) => parent >= 0 && children[parent].push(i))

  const resolved = bones.map((bone, i): ResolvedBone => ({
    ...bone,
    parentIndex: parentIndices[i],
    children: children[i],
    tail: children[i].length ? bones[children[i][0]].position : bone.position,
    deform: children[i].length > 0 && bone.pieces === undefined,
    inMask: undefined,
  }))
  for (const [i, bone] of resolved.entries()) {
    if (bone.mask === '') throw new Error(`bone "${bone.name}" has an empty mask name`)
    if (bone.mask !== undefined && bone.parentIndex < 0) {
      throw new Error(`bone "${bone.name}" starts mask "${bone.mask}" but has no parent to anchor it`)
    }
    if (bone.falloff !== undefined && !(bone.falloff >= 0 && bone.deform)) {
      throw new Error(`bone "${bone.name}" has falloff ${bone.falloff}; it must be 0 or more, on a bone with a child joint and no pieces`)
    }
    for (let j = i; j >= 0 && bone.inMask === undefined; j = resolved[j].parentIndex) bone.inMask = resolved[j].mask
  }
  for (const name of new Set(resolved.map((bone) => bone.inMask))) {
    if (name !== undefined && !resolved.some((bone) => bone.inMask === name && bone.deform)) {
      throw new Error(`mask "${name}" has no deforming bone; end its chains with child joints`)
    }
  }
  if (!resolved.some((bone) => bone.deform || bone.pieces?.length)) {
    throw new Error('skeleton has no deforming bone or rigid piece assignments; add a child joint to a deforming bone or assign model pieces to bones')
  }
  return resolved
}

export function boneLines(bones: ResolvedBone[]): BoneLine[] {
  return bones.flatMap((bone, boneIndex) => (bone.deform ? [{ start: bone.position, end: bone.tail, boneIndex, falloff: bone.falloff }] : []))
}

/** Length of the bone's segment, joint to tail. */
export function boneLength(bone: ResolvedBone): number {
  return distance(bone.position, bone.tail)
}

function assertVec3(value: Vec3, what: string): void {
  if (value.length !== 3 || !value.every(Number.isFinite)) throw new Error(`${what} must be finite [x, y, z] numbers, got ${JSON.stringify(value)}`)
}
