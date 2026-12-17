import { Bone, Quaternion, Vector3, type Skeleton, type SkinnedMesh } from 'three'

// Four intervals keep neighboring rotations within 45° at a half turn.
const steps = 4
const turn = 2 * Math.PI

/** A skin-only child cancels the portion of its parent's roll still to come along the segment. */
export class Twist extends Bone {
  axis = new Vector3()
  inverseRest = new Quaternion()
  fraction = 0
  angle = 0

  override copy(source: this, recursive?: boolean): this {
    super.copy(source, recursive)
    this.axis.copy(source.axis)
    this.inverseRest.copy(source.inverseRest)
    this.fraction = source.fraction
    this.angle = source.angle
    return this
  }

  override updateMatrix(): void {
    if (this.parent) {
      const q = this.quaternion.multiplyQuaternions(this.inverseRest, this.parent.quaternion)
      const projection = q.x * this.axis.x + q.y * this.axis.y + q.z * this.axis.z
      // At a 180° swing the roll is undefined. Otherwise take the nearest equivalent
      // angle so crossing 180° of roll or negating the quaternion cannot reverse the sleeve.
      if (projection * projection + q.w * q.w > 1e-12) {
        const angle = 2 * Math.atan2(projection, q.w)
        this.angle = angle + turn * Math.round((this.angle - angle) / turn)
      }
      this.quaternion.setFromAxisAngle(this.axis, -this.angle * this.fraction)
    }
    super.updateMatrix()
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
  samples: number[]
}

function samplesFor(skeleton: Skeleton, index: number): Segment | undefined {
  const { bones, boneInverses } = skeleton
  const bone = bones[index]
  const children = bone.children.filter(child => child instanceof Bone)
  if (children.length !== 1 || !(bone.parent instanceof Bone)) return
  const inverse = boneInverses[index]
  const end = boneInverses[bones.indexOf(children[0])]
  const parent = boneInverses[bones.indexOf(bone.parent)]
  const axis = new Vector3().setFromMatrixPosition(end.clone().invert()).applyMatrix4(inverse)
  if (axis.lengthSq() === 0) return
  const rotation = new Quaternion()
  parent.clone().multiply(inverse.clone().invert()).decompose(new Vector3(), rotation, new Vector3())
  rotation.invert()
  const samples = []
  for (let i = 0; i < steps; i++) {
    const sample = new Twist()
    sample.axis.copy(axis).normalize()
    sample.inverseRest.copy(rotation)
    sample.fraction = 1 - i / steps
    bone.add(sample)
    sample.updateMatrixWorld(true)
    samples.push(bones.length)
    bones.push(sample)
    boneInverses.push(inverse.clone())
  }
  samples.push(index)
  return { axis: axis.multiplyScalar(steps / axis.lengthSq()), samples }
}

/** Spread axial rotation over single-child segments that blend with their parent. */
export function distributeTwist(skeleton: Skeleton, meshes: SkinnedMesh[]): void {
  const segments = new Map<number, Segment>()
  for (const index of blendedBones(skeleton, meshes)) {
    const segment = samplesFor(skeleton, index)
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
      skinIndex.setComponent(v, slot, segment.samples[lower])
      if (free === 4 || lower === t) continue
      const weight = skinWeight.getComponent(v, slot)
      skinIndex.setComponent(v, free, segment.samples[lower + 1])
      skinWeight.setComponent(v, free, weight * (t - lower))
      free++
      skinWeight.setComponent(v, slot, weight * (1 - (t - lower)))
    }
  }
}
