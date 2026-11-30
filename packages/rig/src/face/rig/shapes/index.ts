/** The face's ARKit shapes: the motion table's interpolated onto the face, plus the face's own lids, baked as morph targets. */

import type * as THREE from 'three'
import type { Anatomy } from '../anatomy.js'
import type { Motions } from '../motions.js'
import type { Openings, Surface } from '../surface.js'
import { bakeFace } from './bake.js'
import { interpolate } from './interpolate.js'
import { lidShapes } from './lids.js'
import { restTissue } from './tissue.js'

/**
 * Bakes the shapes onto `geometry`, the cut surface `s` in its mesh's coordinates (`referenceToMesh`), and returns the
 * jaw's rigid motion under each jaw shape in reference space, which carries the lower teeth and tongue.
 */
export function shapes(m: Motions, s: Surface, anatomy: Anatomy, openings: Openings, geometry: THREE.BufferGeometry, referenceToMesh: THREE.Matrix4): { jaw: [string, THREE.Matrix4][] } {
  const tissue = restTissue(s, anatomy, openings)
  const lids = lidShapes(tissue)
  const { deltas, jaw } = interpolate(m, tissue)
  bakeFace(geometry, { ...deltas, ...lids.shapes }, lids.turns, tissue, referenceToMesh)
  return { jaw }
}
