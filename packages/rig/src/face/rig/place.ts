/** Where the teeth, tongue and eyeballs go (FaceOptions.parts): at the mouth and eyes, with the rigid motions of the shapes that move them. */

import * as THREE from 'three'
import { LOOK } from '../contract.js'
import { EYEBALL, type Placement } from '../parts/index.js'
import type { Anatomy } from './anatomy.js'

/** The mouth width the parts are made for, and a human eyeball's radius. */
const MOUTH_WIDTH = 0.05
/** The parts' coordinates (+Z forward, the left at +X) to reference space (+X forward, the left at -Z). */
const TURN = new THREE.Matrix4().makeRotationY(Math.PI / 2)

/**
 * The placement of the parts in the object's coordinates (`modelToReference` takes those to reference space): the mouth
 * parts where the lips meet, the teeth's arches scaled to the mouth's width across and in depth and the tongue at its
 * own size, carried by the jaw's motion under each jaw shape (`jaw`, in reference space); the eyeballs in their sockets,
 * turned by the eyeLook shapes. `lipsMeet` is how far behind the lower lip's landmark the lips meet.
 */
export function place(a: Anatomy, jaw: [string, THREE.Matrix4][], modelToReference: THREE.Matrix4, lipsMeet: number): Placement {
  const referenceToModel = modelToReference.clone().invert()
  const at = (center: THREE.Vector3, scale: THREE.Vector3) => referenceToModel.clone().multiply(new THREE.Matrix4().makeTranslation(center).multiply(TURN).scale(scale)).toArray()
  const motion = ([name, m]: [string, THREE.Matrix4]): [string, number[]] => [name, referenceToModel.clone().multiply(m).multiply(modelToReference).toArray()]
  const { center, left, right } = a.mouth
  // where the lips meet, no farther forward than the lower lip puts it: a moustache or overhanging upper lip in front of
  // the mouth puts mouthCenter on its own surface
  const front = new THREE.Vector3(Math.min(center.x, a.point('lowerLip').x - lipsMeet), center.y, center.z)
  const width = (right - left) / MOUTH_WIDTH
  return {
    teeth: at(front, new THREE.Vector3(width, 1, width)),
    tongue: at(front, new THREE.Vector3(1, 1, 1)),
    jaw: jaw.map(motion),
    eyes: a.eyes.map((eye, i) => ({ at: at(eye.center, new THREE.Vector3().setScalar(eye.radius)), size: eye.radius / EYEBALL, looks: looks(eye.center, i ? 'Right' : 'Left').map(motion) })),
  }
}

const LOOK_DIRECTIONS = ['In', 'Out', 'Up', 'Down'] as const

/** The eyeLook shapes of the eye centered at `center` as rotations about it, in reference space. */
function looks(center: THREE.Vector3, side: 'Left' | 'Right'): [string, THREE.Matrix4][] {
  // the left eye sits at -z, and a turn about +y swings the gaze (+x) toward -z
  const out = side === 'Left' ? 1 : -1
  const Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1)
  const turns: Record<keyof typeof LOOK, [THREE.Vector3, number]> = { In: [Y, -out], Out: [Y, out], Up: [Z, 1], Down: [Z, -1] }
  return LOOK_DIRECTIONS.map((direction) => {
    const [axis, sign] = turns[direction]
    const turn = new THREE.Matrix4().makeRotationAxis(axis, sign * LOOK[direction])
    const m = new THREE.Matrix4().makeTranslation(center).multiply(turn).multiply(new THREE.Matrix4().makeTranslation(center.clone().negate()))
    return [`eyeLook${direction}${side}`, m]
  })
}
