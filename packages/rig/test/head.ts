import * as THREE from 'three'
import type { FaceLandmarks, FaceOptions } from '../dist/index.js'
import { applyFace, type AppliedFace } from '../dist/face/edit.js'
import { defaultParts } from '../dist/face/parts/index.js'
import { ALL, checkLandmarks } from '../dist/face/landmarks.js'
import { motions } from '../dist/face/rig/motions.js'

export interface Head {
  geometry: THREE.BufferGeometry
  /** The face rig's landmarks, sampled on the surface. */
  landmarks: FaceLandmarks
}

/** The head's half extents across, up and forward, and its center's height, in meters. */
const RADII = new THREE.Vector3(0.08, 0.13, 0.1)
const HEIGHT = 1.66

/**
 * A closed ellipsoid head (facing +z, meters, the character's left at +x), as the face rig expects a character's head
 * with the eyes painted on, with the landmarks where its front meets the reference face's in a front view.
 */
export async function closedHead(): Promise<Head> {
  const geometry = new THREE.SphereGeometry(1, 128, 96).scale(RADII.x, RADII.y, RADII.z).translate(0, HEIGHT, 0)
  const { points } = await motions()
  // reference space faces +x with the left at -z
  const front = (y: number, z: number): [number, number, number] => [-z, y, RADII.z * Math.sqrt(1 - ((y - HEIGHT) / RADII.y) ** 2 - (z / RADII.x) ** 2)]
  const landmarks = Object.fromEntries(ALL.map((name) => [name, name === 'hairline' ? front(1.75, 0) : front(points[name].y, points[name].z)]))
  checkLandmarks(landmarks)
  return { geometry, landmarks }
}

/** Rigs the face of `object` as CachedRigLoader does on a miss, without the cache. Imports the rigging code only when called. */
export async function rigFace(object: THREE.Object3D, options: FaceOptions): Promise<AppliedFace> {
  const { computeFace } = await import('../dist/face/rig/index.js')
  return applyFace(object, await computeFace(object, options.landmarks), await (options.parts ?? defaultParts)())
}
