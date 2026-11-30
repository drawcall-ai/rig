/**
 * Rigs a head with the ARKit blendshapes from landmarks placed on its skin: the computation a face cache miss loads, kept
 * under face/rig/ so a hit loads none of it. The pipeline fits the face to the motion table's reference landmarks, then
 * composes the steps over the shared core here (Surface, Anatomy, the motion table): refine the skin near the lips and
 * eyes, paint over the painted eyes, cut the mouth and eyes open, bake the shapes, place the parts and split off what
 * the shapes move.
 */

import * as THREE from 'three'
import { FACE_BONES } from '../contract.js'
import { faceMesh, meshes } from '../edit.js'
import { anatomy } from './anatomy.js'
import { cutEye } from './cut/eyes.js'
import { cutMouth } from './cut/mouth.js'
import { similarity } from './fit.js'
import { FITTED, type FaceLandmarks } from '../landmarks.js'
import { paint } from './paint.js'
import { encode, packed } from './encode.js'
import { motions } from './motions.js'
import { place } from './place.js'
import { refine } from './refine.js'
import { shapes } from './shapes/index.js'
import { split } from './split.js'
import { Surface } from './surface.js'

/**
 * What rigging the face of `object` changes, leaving it unchanged: the glb applyFace() applies, from landmarks in world
 * space, as skeleton joints are given.
 */
export async function computeFace(object: THREE.Object3D, landmarks: FaceLandmarks): Promise<Uint8Array<ArrayBuffer>> {
  // landmarks and the returned bones are in world space, as skeleton joints are; the edit is in the object's coordinates
  const mesh = faceMesh(object, landmarks.noseTip)
  if (mesh.geometry.morphAttributes.position?.length) throw new Error(`face: mesh "${mesh.name}" already has morph targets`)
  const m = await motions()
  const reference = FITTED.map((name) => m.points[name])
  const world = FITTED.map((name) => new THREE.Vector3(...landmarks[name]))
  // the jaw's depth varies most between stylized faces, so it would tilt the fit; the shapes' landmark spline still matches it
  const fit = FITTED.flatMap((name, i) => (name.startsWith('jaw') ? [] : [i]))
  const worldToReference = similarity(fit.map((i) => world[i]), fit.map((i) => reference[i]))
  const referenceToWorld = worldToReference.clone().invert()
  const modelToReference = worldToReference.clone().multiply(object.matrixWorld)
  const meshToReference = worldToReference.clone().multiply(mesh.matrixWorld)
  const referenceToMesh = meshToReference.clone().invert()

  const surface = new Surface(mesh.geometry, meshToReference)
  const a = anatomy(landmarks, worldToReference, surface)
  refine(surface, a)
  // the face's material is the one over the eyes, which the eye cut keeps in place
  const materials = [mesh.material].flat()
  const material = surface.materials[surface.front(a.eyes[0].y, a.eyes[0].z).faceIndex ?? -1]
  const faceMaterial = materials[material]
  if (!faceMaterial) throw new Error(`face: found no material of mesh "${mesh.name}" over the left eye's landmarks`)
  // the maps are painted over the eyes while the skin still covers them
  const painted = paint(surface, a.eyes, faceMaterial)
  // cavity and socket triangles carry the material index after the face's own
  const cavity = materials.length
  const openings = { mouth: cutMouth(surface, a, cavity), rims: a.eyes.map((eye) => cutEye(surface, eye, cavity)) }
  const geometry = surface.geometry(referenceToMesh)
  const { jaw } = shapes(m, surface, a, openings, geometry, referenceToMesh)

  const { moving, interior, removed } = split(mesh, geometry, cavity)
  const position = (p: THREE.Vector3) => p.clone().applyMatrix4(referenceToWorld).toArray()
  // FACE_BONES' eye frame: +Z forward, +Y up, +X the face's left, which in reference space is a quarter turn about y
  const eye = new THREE.Quaternion()
  referenceToWorld.decompose(new THREE.Vector3(), eye, new THREE.Vector3())
  const eyeRotation = eye.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)).toArray()
  return encode({ Face: moving, Cavity: interior }, {
    mesh: meshes(object).indexOf(mesh),
    material,
    removed,
    paint: await packed(painted.paint),
    normalPaint: await packed(painted.normalPaint),
    parts: place(a, jaw, modelToReference, m.points.lowerLip.x - m.points.mouthCenter.x),
    bones: [
      { name: FACE_BONES.leftEye, position: position(a.eyes[0].center), rotation: eyeRotation },
      { name: FACE_BONES.rightEye, position: position(a.eyes[1].center), rotation: eyeRotation },
      { name: FACE_BONES.teeth, position: position(a.mouth.center), rotation: [0, 0, 0, 1] },
    ],
    deviation: Object.fromEntries(FITTED.map((name, i) => [name, Math.round(world[i].clone().applyMatrix4(worldToReference).distanceTo(reference[i]) * 1000)])),
  })
}
