/**
 * The face rig's contract with the layers that load, skin, drive and shade it: its options, the bones and data it leaves,
 * apart from the rigging code so they bundle without it.
 */

import type { Object3D } from 'three'
import type { SkeletonBone } from '../skin/skeleton.js'
import type { FaceLandmarks } from './landmarks.js'

export interface FaceOptions {
  landmarks: FaceLandmarks
  /** The bone the eyes and teeth hang under. */
  head: string
  /**
   * Creates the teeth, tongue and eyeball to add in place of the packaged ones, written inline in the load like
   * RigRequest.object. Its meshes are in meters, facing +Z with +Y up and the character's left at +X, under nodes named
   * `TeethUpper`, `TeethLower` and `Tongue`, made for a mouth 50 mm wide with the origin where the lips meet, and `Eye`,
   * a human eyeball scaled to a unit sphere about the origin gazing +Z, which both eyes use. The face rig scales the
   * teeth to the mouth's width, across and in depth, keeps the tongue at its own size, scales the eyeball to each eye,
   * bending it so that what lies within 36.5° of the gaze, a human iris, keeps its human size. Their materials are kept
   * as authored, the packaged eyes brown. Morph targets the parts carry, such as the tongue's `tongueOut`, are kept and
   * listed in FaceResult.shapes; a `Tongue` without `tongueOut` leaves that shape out. The rig takes ownership of what
   * it returns, disposing it with the rig, so return a fresh object on each call, materials included.
   */
  parts?: () => Object3D | Promise<Object3D>
}

/**
 * The bones the face rig adds under the head bone, so a skeleton with a face must not already use these names. The eye
 * bones rest in the face's frame, as glTF and VRM orient heads: local +Z looks forward, +Y is up and +X is the
 * character's left. A driver turns an eye by rotating it from rest about its local Y (positive toward the character's
 * left) and local X (positive downward), whatever the model's orientation. The eight `eyeLook*` shapes turn the
 * eyeballs too, so a driver turns the eyes with the shapes or with these bones, never both. Weight 1 of a shape turns
 * the eye by LOOK; the shapes also move the lids with the gaze, which the bones do not, though for `eyeLookIn`,
 * `eyeLookOut` and `eyeLookDown` only partly.
 */
export const FACE_BONES = { leftEye: 'LeftEye', rightEye: 'RightEye', teeth: 'Teeth' } as const

/**
 * Radians an eye turns at an eyeLook weight of 1, in each direction, which ARKit leaves open: about as far as Ready Player
 * Me avatars' eyes turn, so drivers made for them aim these eyes too; also the angle to turn FACE_BONES' eyes by.
 */
export const LOOK = 0.5

export interface FaceResult {
  /**
   * The face's morph targets, the 52 ARKit blendshapes, on each mesh RigRequest.face adds that they move, with any
   * other morph targets of FaceOptions.parts. The `eyeLook` shapes also turn the eyeballs (LOOK gives the angle).
   */
  shapes: string[]
  /**
   * Per fitted landmark, how far it lies from where the reference face's proportions put it, in millimeters on the head scaled
   * to human size, not in model units. Stylization moves both sides and whole features alike, most landmarks up to 12,
   * the jaw more; a landmark 10 or more beyond its mirror partner, or beyond the rest of its feature (brow, eye, mouth),
   * is likely misplaced. A midline landmark has no partner: they mostly stay under 10, and one above 12 is likely
   * misplaced.
   */
  deviation: Record<string, number>
}

/** Throws unless the face rig can hang its bones under `head`: the head is a bone, has a child ending its segment, and no bone already uses a FACE_BONES name. */
export function checkFaceBones(skeleton: readonly SkeletonBone[], head: string): void {
  const names = new Set(skeleton.map((bone) => bone.name))
  if (!names.has(head)) throw new Error(`CachedRigLoader face.head "${head}" is not a bone of the skeleton`)
  // the face bones follow the requested ones, so a childless head would end its segment at LeftEye
  if (!skeleton.some((bone) => bone.parent === head)) throw new Error(`CachedRigLoader face.head "${head}" needs a child bone ending its segment, such as a head-top tip`)
  const taken = Object.values(FACE_BONES).filter((name) => names.has(name))
  if (taken.length) throw new Error(`CachedRigLoader skeleton already has ${taken.join(', ')}, which the face rig adds; rename or remove them`)
}
