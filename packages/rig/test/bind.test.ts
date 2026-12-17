import assert from 'node:assert/strict'
import * as THREE from 'three'
import { pose } from '../dist/pose.js'
import { rigged } from './rigged.js'

// Binding bakes each mesh into the container's coordinates, keeping its material, userData and morphs; replaces
// the old armature, keeping what hangs off it in place; and records the bind pose that pose() returns to.
{
  const geometry = new THREE.BoxGeometry()
  geometry.morphTargetsRelative = true
  geometry.morphAttributes.position = [new THREE.Float32BufferAttribute(new Float32Array(24 * 3).fill(0.1), 3)]
  const material = new THREE.MeshBasicMaterial()
  const source = new THREE.Mesh(geometry, material)
  source.position.x = 1
  source.name = 'surface'
  source.userData.tag = 'kept'
  source.morphTargetInfluences = [0.25]
  const model = new THREE.Group().add(source)
  model.position.x = 10
  const old = new THREE.Bone()
  const marker = new THREE.Object3D()
  marker.position.y = 2
  old.add(marker)
  model.add(old)
  const initial = Array.from(geometry.getAttribute('position').array)
  await rigged(model, [{ name: 'body', position: [10, 0, 0], pieces: [0] }])

  const bound = model.getObjectByName('surface')
  const root = model.getObjectByName('body')
  assert.ok(bound instanceof THREE.SkinnedMesh && root instanceof THREE.Bone)
  const positions = bound.geometry.getAttribute('position')
  assert.equal(bound.geometry.getAttribute('skinWeight').count, positions.count)
  for (let i = 0; i < positions.count; i++) {
    assert.ok(Math.abs(positions.getX(i) - initial[i * 3] - 1) < 1e-6)
    assert.equal(positions.getY(i), initial[i * 3 + 1])
    assert.equal(positions.getZ(i), initial[i * 3 + 2])
  }
  assert.equal(bound.material, material)
  assert.equal(bound.userData.tag, 'kept')
  assert.deepEqual(bound.morphTargetInfluences, [0.25])
  assert.equal(bound.geometry.morphAttributes.position?.[0].count, 24)
  assert.equal(bound.skeleton.bones[0], root)
  assert.equal(bound.bindMatrix.elements[12], 10)
  assert.equal(bound.skeleton.boneInverses[0].elements[12], -10)
  assert.equal(root.parent, model)
  assert.equal(marker.parent, model)
  assert.equal(old.parent, null)
  assert.equal(marker.getWorldPosition(new THREE.Vector3()).y, 2, 'attachments keep their world pose')

  model.position.x += 7
  root.position.set(2, 1, 0)
  model.updateMatrixWorld(true)
  const vertex = new THREE.Vector3().fromBufferAttribute(positions, 0)
  const posed = bound.applyBoneTransform(0, vertex.clone()).applyMatrix4(bound.matrixWorld)
  assert.ok(posed.distanceTo(vertex.clone().add(new THREE.Vector3(19, 1, 0))) < 1e-6, 'bone and host motion apply to the bind pose')
  pose(model, {})
  const reset = bound.applyBoneTransform(0, vertex.clone()).applyMatrix4(bound.matrixWorld)
  assert.ok(reset.distanceTo(vertex.clone().add(new THREE.Vector3(17, 0, 0))) < 1e-6, 'rest metadata describes the bind pose in the final hierarchy')
}

console.log('bind.test.ts passed')
