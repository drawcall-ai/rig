import { Bone, MathUtils, Quaternion, Vector3, type Skeleton, type SkinnedMesh } from 'three'

// Four intervals keep neighboring rotations within 45° at a half turn.
const steps = 4
const relative = new Quaternion()

/** A skin-only child cancels the portion of its parent's twist still to come along the segment. */
export class Twist extends Bone {
  axis = new Vector3()
  inverseRest = new Quaternion()
  fraction = 0
  private direction = 0

  override copy(source: this, recursive?: boolean): this {
    super.copy(source, recursive)
    this.axis.copy(source.axis)
    this.inverseRest.copy(source.inverseRest)
    this.fraction = source.fraction
    this.direction = source.direction
    return this
  }

  override updateMatrix(): void {
    if (this.parent) {
      const q = relative.multiplyQuaternions(this.inverseRest, this.parent.quaternion)
      const projection = q.x * this.axis.x + q.y * this.axis.y + q.z * this.axis.z
      // A pure half-turn swing has no defined twist.
      if (projection * projection + q.w * q.w > 1e-12) {
        const angle = Math.atan2(2 * projection * q.w, q.w * q.w - projection * projection)
        this.quaternion.setFromAxisAngle(this.axis, -this.twist(angle) * this.fraction)
      }
    }
    super.updateMatrix()
  }

  // Keep the approach direction through a half turn. Beyond it, ease back to the
  // principal angle by the next quarter turn so repeated circles cannot wind up the skin.
  private twist(angle: number): number {
    const magnitude = Math.abs(angle)
    if (magnitude <= Math.PI / 2) {
      this.direction = 0
      return angle
    }
    const sign = Math.sign(angle)
    this.direction ||= sign
    if (this.direction === sign) return angle
    return angle + this.direction * 2 * Math.PI * MathUtils.smoothstep(magnitude, Math.PI / 2, Math.PI)
  }
}

// The solver orders weights strongest first. Rigid assignments have no second influence.
function blendedBones(skeleton: Skeleton, meshes: SkinnedMesh[]) {
  const { bones } = skeleton
  const blended = new Set<number>()
  for (const { geometry } of meshes) {
    const { skinIndex, skinWeight } = geometry.attributes
    for (let v = 0; v < skinIndex.count; v++) {
      if (skinWeight.getY(v) === 0) continue
      const a = skinIndex.getX(v)
      const b = skinIndex.getY(v)
      if (bones[a].parent === bones[b]) blended.add(a)
      if (bones[b].parent === bones[a]) blended.add(b)
    }
  }

  return blended
}

interface Segment {
  axis: Vector3
  twists: number[]
}

function addTwists(skeleton: Skeleton, index: number): Segment | undefined {
  const { bones, boneInverses } = skeleton
  const bone = bones[index]
  const children = bone.children.filter((child) => child instanceof Bone)
  if (children.length !== 1 || !(bone.parent instanceof Bone)) return
  // A segment ending in a tip joint is a chain's last part, such as a skull, which turns as one piece
  if (!children[0].children.some((child) => child instanceof Bone)) return
  const inverse = boneInverses[index]
  const end = boneInverses[bones.indexOf(children[0])]
  const parent = boneInverses[bones.indexOf(bone.parent)]
  const axis = new Vector3().setFromMatrixPosition(end.clone().invert()).applyMatrix4(inverse)
  if (axis.lengthSq() === 0) return
  const rotation = new Quaternion()
  parent.clone().multiply(inverse.clone().invert()).decompose(new Vector3(), rotation, new Vector3())
  rotation.invert()
  const twists = []
  for (let i = 0; i < steps; i++) {
    const twist = new Twist()
    twist.axis.copy(axis).normalize()
    twist.inverseRest.copy(rotation)
    twist.fraction = 1 - i / steps
    bone.add(twist)
    twist.updateMatrixWorld(true)
    twists.push(bones.length)
    bones.push(twist)
    boneInverses.push(inverse.clone())
  }
  twists.push(index)
  return { axis: axis.multiplyScalar(steps / axis.lengthSq()), twists }
}

/** Spread axial rotation over single-child segments between two others that blend with their parent. */
export function distributeTwist(skeleton: Skeleton, meshes: SkinnedMesh[]): void {
  const segments = new Map<number, Segment>()
  for (const index of blendedBones(skeleton, meshes)) {
    const segment = addTwists(skeleton, index)
    if (segment) segments.set(index, segment)
  }
  if (!segments.size) return
  skeleton.init()

  for (const mesh of meshes) splitWeights(mesh, segments)
}

function splitWeights({ geometry, bindMatrix, skeleton }: SkinnedMesh, segments: Map<number, Segment>): void {
  const point = new Vector3()
  const { position, skinIndex, skinWeight } = geometry.attributes
  for (let v = 0; v < position.count; v++) {
    let count = 4
    while (count && !skinWeight.getComponent(v, count - 1)) count--
    let free = count
    for (let slot = 0; slot < count; slot++) {
      const index = skinIndex.getComponent(v, slot)
      const segment = segments.get(index)
      if (!segment) continue
      point.fromBufferAttribute(position, v).applyMatrix4(bindMatrix).applyMatrix4(skeleton.boneInverses[index])
      const t = Math.max(0, Math.min(steps, point.dot(segment.axis)))
      // Keep every original influence. Only split a weight when a slot is free.
      const lower = free === 4 ? Math.round(t) : Math.floor(t)
      skinIndex.setComponent(v, slot, segment.twists[lower])
      if (free === 4 || lower === t) continue
      const weight = skinWeight.getComponent(v, slot)
      skinIndex.setComponent(v, free, segment.twists[lower + 1])
      skinWeight.setComponent(v, free, weight * (t - lower))
      free++
      skinWeight.setComponent(v, slot, weight * (1 - (t - lower)))
    }
  }
}
