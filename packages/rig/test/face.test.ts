import './offline.js'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { CachedRigLoader, type FaceLandmarks, type SkeletonBone } from '../dist/index.js'
import { ALL, checkLandmarks } from '../dist/face/landmarks.js'
import { sewCavity } from '../dist/face/rig/cut/sew.js'
import { subdivide } from '../dist/face/rig/refine.js'
import { Surface } from '../dist/face/rig/surface.js'
import { encode } from '../dist/face/rig/encode.js'
import { readFace } from '../dist/face/edit.js'
import { closedHead, rigFace } from './head.js'

// a slit 14 vertices long, at which rounding takes the far corner's angle in the cavity's profile past π
const slit = new THREE.BufferGeometry().setFromPoints(Array.from({ length: 26 }, (_, i) => new THREE.Vector3(0, i < 14 ? 0 : -0.001, ((i < 14 ? i : i - 13) / 13 - 0.5) * 0.04)))
slit.setIndex([0, 1, 14])
const sewn = new Surface(slit, new THREE.Matrix4())
sewCavity(sewn, Array.from({ length: 14 }, (_, i) => i), [0, ...Array.from({ length: 12 }, (_, i) => 14 + i), 13], new THREE.Vector3(), 1)
assert.ok(sewn.positions.every(Number.isFinite), 'the cavity is finite whatever the slit\'s length')
// a coarse quad cut by a uv seam along its diagonal: refining its corner halves both sides of each edge alike, so no
// crack opens, and the corner ends up as fine as asked
const quad = new THREE.BufferGeometry()
quad.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0.02, 0, 0, 0, 0.02, 0, 0.02, 0, 0, 0.02, 0.02, 0, 0, 0.02], 3))
quad.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 0, 0.5, 1, 1, 1, 0.5, 0], 2))
quad.setIndex([0, 1, 2, 3, 4, 5])
const coarse = new Surface(quad, new THREE.Matrix4())
const corner = new THREE.Box3(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(1, 0.005, 0.005))
subdivide(coarse, [[corner, 0.004]])
const edges = new Map<string, number>()
for (let t = 0; t < coarse.triangles.length; t += 3) {
  const p = [0, 1, 2].map((k) => coarse.point(coarse.triangles[t + k]))
  for (let k = 0; k < 3; k++) {
    const [a, b] = [p[k], p[(k + 1) % 3]].map((v) => v.toArray().map((x) => x.toFixed(6)).join()).sort()
    edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) ?? 0) + 1)
    if (corner.containsPoint(p[k])) assert.ok(p[k].distanceTo(p[(k + 1) % 3]) <= 0.004 + 1e-9, 'the corner is refined')
  }
}
const open = [...edges].filter(([, n]) => n === 1).map(([e]) => e.split('|').map((v) => new THREE.Vector3(...v.split(',').map(Number))))
assert.ok(Math.abs(open.reduce((sum, [a, b]) => sum + a.distanceTo(b), 0) - 0.08) < 1e-6, 'only the quad\'s outline is open')

const { geometry, landmarks } = await closedHead()
const head = (g = geometry.clone()) => new THREE.Group().add(new THREE.Mesh(g, new THREE.MeshStandardMaterial()))
const rig = (l: FaceLandmarks, object = head()) => rigFace(object, { landmarks: l, head: 'Head' })

// landmarks arrive as untyped data (an agent's JSON), so the face rig validates them at runtime
const { hairline: _, ...missing } = landmarks
assert.throws(() => checkLandmarks(missing), /missing landmarks hairline/)
assert.throws(() => checkLandmarks({ ...landmarks, nose: [0, 0, 0] }), /unknown landmarks nose/)
assert.throws(() => checkLandmarks({ ...landmarks, hairline: [0, Number.NaN, 0] }), /landmark hairline must be finite/)
// Left is the character's own left; the viewer's left mirrors the fit
const swapped = { ...landmarks }
for (const name of ALL) {
  const mirror = ALL.find((other) => other === name.replace(/Left$|Right$/, (side) => (side === 'Left' ? 'Right' : 'Left')))
  if (mirror) swapped[name] = landmarks[mirror]
}
await assert.rejects(rig(swapped), /Left and Right are swapped/)
const morphed = geometry.clone()
morphed.morphAttributes.position = [morphed.getAttribute('position').clone()]
await assert.rejects(rig(landmarks, head(morphed)), /already has morph targets/)
// the loader rejects bones the face rig cannot add before creating the model
const load = (extra: SkeletonBone[], headBone = 'Head') => new CachedRigLoader().loadAsync({
  object: () => { throw new Error('created') },
  skeleton: [{ name: 'Head', position: [0, 0, 0] }, { name: 'HeadEnd', parent: 'Head', position: [0, 1, 0] }, ...extra],
  face: { landmarks, head: headBone },
})
await assert.rejects(load([], 'Neck'), /face.head "Neck" is not a bone/)
await assert.rejects(load([], 'HeadEnd'), /face.head "HeadEnd" needs a child bone/)
await assert.rejects(load([{ name: 'LeftEye', parent: 'Head', position: [0, 0.5, 0], pieces: [] }]), /already has LeftEye, which the face rig adds/)

// a face map placed by a uv transform (as glTF's KHR_texture_transform sets it) keeps it once the eyes are painted over
const mapped = geometry.clone()
const position = mapped.getAttribute('position')
mapped.setAttribute('uv', new THREE.Float32BufferAttribute(Array.from({ length: position.count }, (_, v) => [position.getX(v) + 0.5, position.getY(v) - 1.2]).flat(), 2))
const map = new THREE.DataTexture(Uint8Array.from(Array.from({ length: 64 * 64 }, () => [200, 120, 100, 255]).flat()), 64, 64)
map.offset.set(0.25, 0.5)
map.repeat.set(0.5, 0.5)
const object = new THREE.Group().add(new THREE.Mesh(mapped, new THREE.MeshStandardMaterial({ map })))
const result = await rig(landmarks, object)
assert.deepEqual(result.bones.map((b) => b.name), ['LeftEye', 'RightEye', 'Teeth'])
assert.ok(result.bones[0].position[0] > 0, 'the character\'s left eye sits on its left (+x)')
const owned = (applied: typeof result) => [...applied.owned].map(([bone, meshes]) => [bone, meshes.map((mesh) => mesh.name)])
assert.deepEqual(owned(result), [['LeftEye', ['EyeLeft']], ['RightEye', ['EyeRight']], ['Teeth', ['TeethUpper', 'TeethLower', 'Tongue']]])
// the 52 ARKit blendshapes and only those
const ARKIT = ['browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut']
assert.deepEqual([...result.shapes].sort(), ARKIT)
assert.deepEqual(object.children.map((c) => c.name), ['', 'EyeLeft', 'EyeRight', 'TeethUpper', 'TeethLower', 'Tongue'])
const [faceMesh, eyeLeft, eyeRight, , lowerTeeth, tongue] = object.children
assert.ok(faceMesh instanceof THREE.Mesh && eyeLeft instanceof THREE.Mesh && eyeRight instanceof THREE.Mesh && lowerTeeth instanceof THREE.Mesh && tongue instanceof THREE.Mesh)
assert.deepEqual(faceMesh.children.map((c) => c.name), ['Face', 'Cavity'])
const [moving, cavity] = faceMesh.children
assert.ok(moving instanceof THREE.Mesh && cavity instanceof THREE.Mesh)
const targets = (mesh: THREE.Mesh) => Object.keys(mesh.morphTargetDictionary ?? {})
assert.ok(!faceMesh.geometry.morphAttributes.position && targets(moving).includes('jawOpen'), 'only the moving part of the face morphs')
// the slit's upper and lower copies share their rest position: a shape keeping the lips together moves them alike, and
// jawOpen parts them
const rest = moving.geometry.getAttribute('position')
const byPlace = new Map<string, number[]>()
for (let v = 0; v < rest.count; v++) {
  const key = new THREE.Vector3().fromBufferAttribute(rest, v).toArray().map((x) => x.toFixed(6)).join()
  byPlace.set(key, [...byPlace.get(key) ?? [], v])
}
const copies = [...byPlace.values()].filter((vs) => vs.length > 1)
const delta = (name: string) => moving.geometry.morphAttributes.position[moving.morphTargetDictionary?.[name] ?? -1]
const apart = (name: string, [a, b]: number[]) => new THREE.Vector3().fromBufferAttribute(delta(name), a).distanceTo(new THREE.Vector3().fromBufferAttribute(delta(name), b))
assert.ok(copies.every((pair) => apart('mouthPressLeft', pair) < 1e-6), 'mouthPress keeps the lips together')
assert.ok(copies.some((pair) => apart('jawOpen', pair) > 0.01), 'jawOpen parts the lips')
// the parts meet at vertices no shape moves, so nothing cracks open between them
const still = new Set(Array.from({ length: faceMesh.geometry.getAttribute('position').count }, (_, v) => new THREE.Vector3().fromBufferAttribute(faceMesh.geometry.getAttribute('position'), v).toArray().join()))
const deltas = (mesh: THREE.Mesh) => [...mesh.geometry.morphAttributes.position ?? [], ...mesh.geometry.morphAttributes.normal ?? []]
const shared = Array.from({ length: moving.geometry.getAttribute('position').count }, (_, v) => v).filter((v) => still.has(new THREE.Vector3().fromBufferAttribute(moving.geometry.getAttribute('position'), v).applyMatrix4(moving.matrix).toArray().join()))
assert.ok(shared.length > 0, 'the moving part borders the still part')
assert.ok(shared.every((v) => deltas(moving).every((d) => !d.getX(v) && !d.getY(v) && !d.getZ(v))), 'no shape moves a vertex the still part shares')
for (const mesh of [moving, cavity, eyeLeft, eyeRight, lowerTeeth, tongue]) {
  const geometry: THREE.BufferGeometry = mesh.geometry
  const { position = [], normal = [] } = geometry.morphAttributes
  assert.ok(position.every((d, i) => [d, normal[i]].some((n) => n.array.some((x) => x !== 0))), `${mesh.name} carries only shapes that move it`)
}
assert.deepEqual(new Set(result.shapes), new Set([moving, cavity, eyeLeft, eyeRight, lowerTeeth, tongue].flatMap(targets)), 'the shapes are those baked anywhere')
// the lower teeth follow the jaw, which only the jaw shapes move: a lip shape such as mouthClose leaves them be
assert.deepEqual(targets(lowerTeeth).sort(), ['jawForward', 'jawLeft', 'jawOpen', 'jawRight'])
const jawOpen = lowerTeeth.geometry.morphAttributes.position?.find((d: THREE.BufferAttribute) => d.name === 'jawOpen')
assert.ok(jawOpen && Array.from({ length: jawOpen.count }, (_, v) => new THREE.Vector3().fromBufferAttribute(jawOpen, v).length()).some((d) => d > 0.02), 'jawOpen drops the lower teeth by centimeters')
assert.deepEqual(targets(eyeLeft).sort(), ['eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft'], 'each eye carries its own looks')
// at full weight a look turns the eyeball rigidly about its center
const ball = eyeLeft.geometry.getAttribute('position')
const center = new THREE.Vector3(...result.bones[0].position)
for (const look of eyeLeft.geometry.morphAttributes.position ?? []) {
  for (let v = 0; v < ball.count; v++) {
    const rest = new THREE.Vector3().fromBufferAttribute(ball, v)
    const turned = rest.clone().add(new THREE.Vector3().fromBufferAttribute(look, v))
    assert.ok(Math.abs(turned.distanceTo(center) - rest.distanceTo(center)) < 1e-6, `${look.name} keeps the eyeball round`)
  }
}
assert.ok(lowerTeeth.morphTargetDictionary?.jawOpen !== undefined && tongue.morphTargetDictionary?.tongueOut !== undefined, 'jaw shapes move teeth and tongue')
assert.ok(lowerTeeth.morphTargetDictionary?.eyeBlinkLeft === undefined, 'shapes that leave the jaw leave the teeth')
assert.ok(cavity.morphTargetDictionary?.jawOpen !== undefined, 'the cavity opens with the jaw')
assert.ok(!Array.isArray(faceMesh.material) && moving.material === faceMesh.material, 'the face keeps its own material, so a GLB export keeps it one mesh')
assert.ok(faceMesh.material instanceof THREE.MeshStandardMaterial && faceMesh.material.map !== map)
assert.deepEqual([faceMesh.material.map?.offset.toArray(), faceMesh.material.map?.repeat.toArray()], [[0.25, 0.5], [0.5, 0.5]])

// landmarks and bones are in world space, as skeleton joints are, so a model turned, scaled and moved by its own and its
// parent's transforms rigs as it is placed; a mesh of its own named like an added part is not taken for one
const placed = head()
placed.rotation.y = Math.PI / 2
placed.scale.setScalar(2)
placed.position.set(0.3, -1, 0)
const decoy = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01).translate(0, 3, 0), new THREE.MeshStandardMaterial())
decoy.name = 'EyeLeft'
placed.add(decoy)
new THREE.Group().translateZ(5).add(placed).updateMatrixWorld()
const toWorld = (p: readonly number[]) => new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(placed.matrixWorld).toArray()
const placedLandmarks = { ...landmarks }
for (const name of ALL) placedLandmarks[name] = toWorld(landmarks[name])
const placedResult = await rig(placedLandmarks, placed)
placedResult.bones.forEach((bone, i) => assert.ok(new THREE.Vector3(...bone.position).distanceTo(new THREE.Vector3(...toWorld(result.bones[i].position))) < 1e-6, `${bone.name} is placed with the model`))
assert.ok(!placedResult.owned.get('LeftEye')?.includes(decoy), 'the eye owns only its eyeball')

// a stored normal delta keeps its size, beyond 1 too
const stored = new THREE.BoxGeometry().toNonIndexed()
stored.setIndex(Array.from({ length: stored.getAttribute('position').count }, (_, i) => i))
stored.morphAttributes.position = [new THREE.Float32BufferAttribute(new Float32Array(stored.getAttribute('position').count * 3).fill(0.01), 3)]
stored.morphAttributes.normal = [new THREE.Float32BufferAttribute(new Float32Array(stored.getAttribute('position').count * 3).fill(1.5), 3)]
const read = await readFace(await encode({ Face: stored }, { mesh: 0, material: 0, removed: [], paint: [], normalPaint: [], parts: { teeth: [], tongue: [], jaw: [], eyes: [] }, bones: [], deviation: {} }))
const readNormal = read.getObjectByName('Face')
assert.ok(readNormal instanceof THREE.Mesh)
assert.ok(Math.abs((readNormal.geometry.morphAttributes.normal?.[0]?.getX(0) ?? 0) - 1.5) < 1e-3, 'normal morph deltas read back at full size')

console.log('face: ok')
