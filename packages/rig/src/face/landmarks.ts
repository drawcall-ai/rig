/** The surface points an agent places on a face. */

import type { Vec3 } from '../vec3.js'

/**
 * Points on the face surface in world space, as skeleton joints are given, Left and Right as the character's own sides
 * (left = up × forward).
 * Place them on the visible skin, as a ray from the front would hit it.
 */
export interface FaceLandmarks {
  /** Inner (nasal) and outer corners of the eye opening. */
  eyeInnerLeft: Vec3; eyeInnerRight: Vec3; eyeOuterLeft: Vec3; eyeOuterRight: Vec3
  /**
   * Highest and lowest point of the eye opening's rim at its middle. On a painted eye, the rim is where the mesh's
   * opening ends, where raycast depth jumps or bends into the lid, even inside a painted lash band.
   */
  lidUpperLeft: Vec3; lidUpperRight: Vec3; lidLowerLeft: Vec3; lidLowerRight: Vec3
  /** Brow above the inner eye corner, above the eye's middle, and above the outer eye corner. */
  browInnerLeft: Vec3; browInnerRight: Vec3; browMidLeft: Vec3; browMidRight: Vec3; browOuterLeft: Vec3; browOuterRight: Vec3
  /** Outer edge of the nose wing, at its widest. */
  noseWingLeft: Vec3; noseWingRight: Vec3
  /** Cheekbone below the outer eye corner, between eye and nose-tip height. */
  cheekLeft: Vec3; cheekRight: Vec3
  /**
   * Jawline at chin height, below the outer eye corner, on the side of the face: under a chin narrower than the eyes, move
   * inward until a ray from the front meets the face's side rather than the jaw's underside behind it. They set how wide
   * the chin stays on `jawOpen`: a chin narrowing into a V means they sit too low or too far in.
   */
  jawLeft: Vec3; jawRight: Vec3
  /**
   * Where the lips meet at the mouth's corners: where the painted lip line ends, where lip colour gives way to skin, even
   * where a shallow groove runs on past it or the crease between the lips stops short of it, since a corner off the
   * painted end tears the lips open on `jawOpen`. On an unpainted mouth, where the crease between the lips stops being deep.
   */
  mouthCornerLeft: Vec3; mouthCornerRight: Vec3
  /**
   * Where the lips meet at the midline: with the corners, it defines the mouth cut. Its height, like `lowerLip`'s, comes
   * from the lips' shape (an untextured profile shows it), not from paint that disagrees with it by a few millimeters,
   * which can tear `jawOpen` into a V below the lip.
   */
  mouthCenter: Vec3
  /** Middle of the lower lip, on its front surface, at the height its shape gives (see `mouthCenter`). */
  lowerLip: Vec3
  /** The forward-most point of the chin and of the nose tip in a side profile; on a flat chin, start at the lower end of its flat stretch. */
  chin: Vec3; noseTip: Vec3
  /** Where the nose meets the upper lip. */
  subnasale: Vec3
  /** Bridge of the nose, just below eye level. */
  noseBridge: Vec3
  /** Between the brows, at inner-brow height. */
  glabella: Vec3
  /**
   * Where the forehead skin ends at the midline: below any fringe hanging in front of it, or for a bald head where the
   * forehead turns into the scalp. The brows ease into the scalp just past it; nothing else above it moves.
   */
  hairline: Vec3
}

export type Landmark = keyof FaceLandmarks

/** Landmarks matched to the reference face's; the hairline is the character's own and only bounds what moves. */
export const FITTED: Landmark[] = [
  ...(['eyeInner', 'eyeOuter', 'lidUpper', 'lidLower', 'browInner', 'browMid', 'browOuter', 'noseWing', 'cheek', 'jaw'] as const).flatMap((n): Landmark[] => [`${n}Left`, `${n}Right`]),
  'noseTip', 'noseBridge', 'subnasale', 'lowerLip', 'chin', 'glabella', 'mouthCornerLeft', 'mouthCornerRight', 'mouthCenter',
]

export const ALL: Landmark[] = [...FITTED, 'hairline']

/** Throws unless `landmarks`, such as an agent's JSON, has every landmark as a finite point and nothing unknown. */
export function checkLandmarks(landmarks: unknown): asserts landmarks is FaceLandmarks {
  if (typeof landmarks !== 'object' || landmarks === null || Array.isArray(landmarks)) throw new Error(`face: landmarks must be an object of named points, got ${JSON.stringify(landmarks)}`)
  const given: Record<string, unknown> = { ...landmarks }
  const names: readonly string[] = ALL
  const unknown = Object.keys(given).filter((name) => !names.includes(name))
  if (unknown.length) throw new Error(`face: unknown landmarks ${unknown.join(', ')}; the landmarks are ${ALL.join(', ')}`)
  const missing = ALL.filter((name) => !(name in given))
  if (missing.length) throw new Error(`face: missing landmarks ${missing.join(', ')}`)
  for (const name of ALL) {
    const p = given[name]
    if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) throw new Error(`face: landmark ${name} must be finite [x, y, z], got ${JSON.stringify(p)}`)
  }
}
