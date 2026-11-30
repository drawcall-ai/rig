/**
 * The face's features in reference space, derived from its landmarks. Positions follow the landmarks; sizes are those of
 * a human head (reference meters). The left side lies at -z.
 */

import * as THREE from 'three'
import type { FaceLandmarks, Landmark } from '../landmarks.js'
import type { Surface } from './surface.js'
import { EYEBALL } from '../parts/index.js'

export interface Eye {
  /** Center of the opening on the front view. */
  y: number; z: number
  halfHeight: number
  halfWidth: number
  /** The eyeball, seated behind the skin at the opening's center. */
  radius: number
  center: THREE.Vector3
}

export interface Anatomy {
  mouth: {
    center: THREE.Vector3
    /** Lateral z of the left (-z) and right corner. */
    left: number; right: number
    /** The lip line's height at z. */
    line: (z: number) => number
  }
  /** Left, then right. */
  eyes: [Eye, Eye]
  /** Landmark points in reference space. */
  point: (name: Landmark) => THREE.Vector3
  /** Height of the hairline at lateral z: nothing above it moves. */
  hairline: (z: number) => number
}

/**
 * How far the ball's front sits behind the skin at the opening's center: a painted eye bulges, and a ball seated on
 * it pokes out sideways at the outer corner, where the face recedes.
 */
const RECESS = 0.0038

/** `toReference` takes world space, where landmarks are given, to reference space; `s` is the skin there. */
export function anatomy(landmarks: FaceLandmarks, toReference: THREE.Matrix4, s: Surface): Anatomy {
  const point = (name: Landmark) => new THREE.Vector3(...landmarks[name]).applyMatrix4(toReference)
  const center = point('mouthCenter'), left = point('mouthCornerLeft'), right = point('mouthCornerRight')
  const line = parabola([left.z, left.y], [center.z, center.y], [right.z, right.y])
  const eye = (side: 'Left' | 'Right'): Eye => {
    const inner = point(`eyeInner${side}`), outer = point(`eyeOuter${side}`), upper = point(`lidUpper${side}`), lower = point(`lidLower${side}`)
    const z = (inner.z + outer.z) / 2
    const halfWidth = Math.abs(outer.z - inner.z) / 2
    const y = (upper.y + lower.y) / 2, radius = Math.max(EYEBALL, 1.05 * halfWidth)
    return { y, z, halfHeight: (upper.y - lower.y) / 2 * 1.04, halfWidth, radius, center: new THREE.Vector3(s.front(y, z).point.x - RECESS - radius, y, z) }
  }
  const hair = point('hairline')
  return {
    mouth: { center, left: left.z, right: right.z, line },
    eyes: [eye('Left'), eye('Right')],
    point,
    hairline: (z) => hair.y + 0.0073 * ((z - hair.z) / 0.0545) ** 2,
  }
}

/** The quadratic y(z) through three points. */
function parabola([z0, y0]: [number, number], [z1, y1]: [number, number], [z2, y2]: [number, number]): (z: number) => number {
  return (z) => y0 * ((z - z1) * (z - z2)) / ((z0 - z1) * (z0 - z2)) + y1 * ((z - z0) * (z - z2)) / ((z1 - z0) * (z1 - z2)) + y2 * ((z - z0) * (z - z1)) / ((z2 - z0) * (z2 - z1))
}
