/** Morph targets baked onto the face: its shapes as deltas and normal deltas in the mesh's coordinates. */

import * as THREE from 'three'
import { LATERAL } from './lids.js'
import { normals, type Tissue } from './tissue.js'

/**
 * Morph targets on the face: deltas and normal deltas in the mesh's coordinates. The skin keeps its own normals at rest,
 * carried onto the vertices the cuts add, so a cut along a lip shades as the surface did; the cavity and sockets get
 * seam-free ones. A shape that turns the skin (`turns`: radians per vertex about reference space's lateral axis) turns those
 * normals halfway with it and halfway to its deformed surface's.
 */
export function bakeFace(geometry: THREE.BufferGeometry, shapes: Record<string, Float32Array>, turns: Record<string, Float32Array>, tissue: Tissue, referenceToMesh: THREE.Matrix4): void {
  const linear = new THREE.Matrix3().setFromMatrix4(referenceToMesh)
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(referenceToMesh)
  const toReference = linear.clone().transpose()
  const toMesh = (n: Float32Array) => new THREE.Float32BufferAttribute(n, 3).applyNormalMatrix(normalMatrix)
  const rest = toMesh(tissue.restNormals)
  const base = rest.clone()
  const original = geometry.getAttribute('normal')
  if (original) for (let v = 0; v < tissue.mouth.cavityStart; v++) base.setXYZ(v, original.getX(v), original.getY(v), original.getZ(v))
  geometry.setAttribute('normal', base)
  const posed = (delta: Float32Array) => {
    const n = toMesh(normals(tissue, tissue.rest.map((x, i) => x + delta[i])))
    for (let i = 0; i < n.count; i++) n.setXYZ(i, n.getX(i) - rest.getX(i), n.getY(i) - rest.getY(i), n.getZ(i) - rest.getZ(i))
    return n
  }
  // halfway between the rest normal turned with the skin, smooth but too dark where the lid is no sphere about the eye,
  // and the deformed surface's, true but showing its facets
  const turned = (turn: Float32Array, delta: Float32Array) => {
    const out = posed(delta), n = new THREE.Vector3(), b = new THREE.Vector3(), p = new THREE.Vector3()
    for (let i = 0; i < turn.length; i++) {
      if (!turn[i]) continue
      b.fromBufferAttribute(base, i)
      p.fromBufferAttribute(out, i).add(b).normalize()
      n.copy(b).applyMatrix3(toReference).applyAxisAngle(LATERAL, turn[i]).applyMatrix3(normalMatrix).normalize()
      n.add(p).normalize().sub(b).toArray(out.array, i * 3)
    }
    return out
  }
  const named = (attribute: THREE.BufferAttribute, name: string) => Object.assign(attribute, { name })
  geometry.morphAttributes.position = Object.entries(shapes).map(([name, delta]) => named(new THREE.Float32BufferAttribute(delta, 3).applyMatrix3(linear), name))
  geometry.morphAttributes.normal = Object.entries(shapes).map(([name, delta]) => named(turns[name] ? turned(turns[name], delta) : posed(delta), name))
  geometry.morphTargetsRelative = true
}
