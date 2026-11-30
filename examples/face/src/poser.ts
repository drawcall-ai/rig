/**
 * Poses a rigged face by hand: its ARKit shapes by name on every mesh carrying them, the eyeLook ones turning the eyes
 * with the lids following, and the head and neck. Any ARKit-compatible driver can stand in for it.
 */

import { FACE_BONES } from '@drawcall/rig'
import * as THREE from 'three'

/** Radians: nod chin down, turn to the face's left, tilt toward its right shoulder. */
export interface HeadPose { nod: number; turn: number; tilt: number }

/** The neck's share of the head motion. */
const NECK_SHARE = 0.4

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1)

export class Poser {
  private readonly targets: { mesh: THREE.Mesh; shapes: [number, string][] }[] = []
  private readonly turners: [(pose: HeadPose) => void, number][]

  /** Construct in the bind pose, which stays the rest; `shapes` are the face's (RigResult.face.shapes). */
  constructor(object: THREE.Object3D, neck: string, readonly shapes: readonly string[]) {
    if (!shapes.length) throw new Error('no rigged face under this object')
    const names = new Set(shapes)
    object.traverse((node) => {
      if (!(node instanceof THREE.Mesh) || !node.morphTargetDictionary) return
      const shapes = Object.entries(node.morphTargetDictionary).flatMap(([name, i]): [number, string][] => (names.has(name) ? [[i, name]] : []))
      if (shapes.length) this.targets.push({ mesh: node, shapes })
    })
    const bone = (name: string) => {
      const found = object.getObjectByName(name)
      if (!found) throw new Error(`no bone "${name}"`)
      return found
    }
    // the eye bones rest in the face's frame (+Z forward, +Y up, +X the face's left); the eyeLook shapes turn the eyes
    const leftEye = bone(FACE_BONES.leftEye)
    if (!leftEye.parent) throw new Error('the eyes hang under no head bone')
    object.updateWorldMatrix(true, true)
    const face = leftEye.getWorldQuaternion(new THREE.Quaternion())
    this.turners = [[turner(bone(neck), face), NECK_SHARE], [turner(leftEye.parent, face), 1 - NECK_SHARE]]
  }

  /** Sets every shape to its weight in `weights` (missing ones to 0), and the head. */
  update(weights: Readonly<Record<string, number>>, head: HeadPose): void {
    for (const { mesh: { morphTargetInfluences: influences }, shapes } of this.targets) {
      if (influences) for (const [i, name] of shapes) influences[i] = weights[name] ?? 0
    }
    for (const [turn, share] of this.turners) turn({ nod: head.nod * share, turn: head.turn * share, tilt: head.tilt * share })
  }
}

/** Turns `bone` from its rest about the face's axes, the frame whose world rotation is `face`. */
function turner(bone: THREE.Object3D, face: THREE.Quaternion): (pose: HeadPose) => void {
  const rest = bone.quaternion.clone()
  // the face's axes in the bone's own frame
  const toBone = bone.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(face)
  const [left, up, forward] = [X, Y, Z].map((axis) => axis.clone().applyQuaternion(toBone))
  const q = new THREE.Quaternion()
  return ({ nod, turn, tilt }) => {
    bone.quaternion.copy(rest)
      .multiply(q.setFromAxisAngle(up, turn))
      .multiply(q.setFromAxisAngle(left, nod))
      .multiply(q.setFromAxisAngle(forward, tilt))
  }
}
