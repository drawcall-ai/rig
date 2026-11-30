import './offline.js'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { Bone, Box3, type BufferGeometry, DataTexture, Float32BufferAttribute, Group, Mesh, type Object3D, MeshStandardMaterial, Quaternion, Skeleton, SkinnedMesh, SphereGeometry, Texture, Uint16BufferAttribute, Vector2, Vector3 } from 'three'
import { CachedRigLoader, pieces, type RigResult } from '../dist/index.js'
import { ALL } from '../dist/face/landmarks.js'
import { EYEBALL } from '../dist/face/parts/index.js'
import { closedHead } from './head.js'

// CachedRigLoader's face rig: keyed by the model going into it, stored as data, and applied alike on every hit
const directory = await mkdtemp(join(tmpdir(), 'rig-face-cache-'))
const cwd = process.cwd()
const post = Worker.prototype.postMessage
let jobs = 0
Worker.prototype.postMessage = function (...args) {
  const message: unknown = args[0]
  if (typeof message === 'object' && message !== null && 'positions' in message && message.positions instanceof Float32Array) jobs++
  return post.apply(this, args)
}

/** The positions of every skinned mesh of `result`. */
function positions(result: RigResult): number[][] {
  const values: number[][] = []
  result.object.traverse((entry) => {
    if (entry instanceof SkinnedMesh) values.push(Array.from(entry.geometry.getAttribute('position').array))
  })
  return values
}

/** Asserts LeftEye rests in the face's frame for a face turned by `turn` from looking along +z: +Z forward, +X its left. */
function assertEyeFrame(result: RigResult, turn: Quaternion): void {
  const eye = result.skeleton.getBoneByName('LeftEye')
  assert.ok(eye)
  const rotation = eye.getWorldQuaternion(new Quaternion())
  const axis = (x: number, y: number, z: number) => new Vector3(x, y, z).applyQuaternion(rotation).dot(new Vector3(x, y, z).applyQuaternion(turn))
  assert.ok(axis(0, 0, 1) > 0.999, 'LeftEye +Z looks forward')
  assert.ok(axis(1, 0, 0) > 0.999, "LeftEye +X points to the character's left")
}

try {
  process.chdir(directory)
  const { geometry, landmarks } = await closedHead()
  // smaller than the face rig's eyeballs, so its piece index shifts once it adds them
  const hat = new Mesh(new SphereGeometry(0.06, 32, 16).translate(0, 1.95, 0), new MeshStandardMaterial())
  hat.name = 'Hat'
  const hatted = () => new Group().add(new Mesh(geometry.clone(), new MeshStandardMaterial()), hat.clone())
  const hatPiece = pieces(hatted()).find((piece) => piece.mesh === 'Hat')
  assert.ok(hatPiece)
  const faced = () => new CachedRigLoader().loadAsync({
    object: hatted,
    skeleton: [
      { name: 'Head', position: [0, 1.55, 0] },
      { name: 'Top', parent: 'Head', position: [0, 1.8, 0] },
      { name: 'HatBone', parent: 'Head', position: [0, 1.9, 0], pieces: [hatPiece.index] },
    ],
    resolution: 16,
    face: { landmarks, head: 'Head' },
  })
  const engine = await faced()
  assert.equal(jobs, 1)
  const bound = (mesh: string) => {
    const skinned = engine.object.getObjectByName(mesh)
    assert.ok(skinned instanceof SkinnedMesh)
    const index = skinned.geometry.getAttribute('skinIndex'), weight = skinned.geometry.getAttribute('skinWeight')
    return new Set(Array.from({ length: index.count }, (_, v) => (weight.getX(v) === 1 ? engine.skeleton.bones[index.getX(v)].name : 'blended')))
  }
  assert.deepEqual(bound('Hat'), new Set(['HatBone']), 'a piece index names the model as created, before the face rig adds bigger pieces')
  assert.deepEqual(bound('EyeLeft'), new Set(['LeftEye']))
  assert.deepEqual(bound('Tongue'), new Set(['Teeth']))
  // skinning moves every mesh directly under the object, the face's parts beside the face mesh
  const skinnedChildren = engine.object.children.filter((child) => child instanceof SkinnedMesh).map((child) => child.name)
  assert.deepEqual(skinnedChildren.sort(), ['', 'Cavity', 'EyeLeft', 'EyeRight', 'Face', 'Hat', 'TeethLower', 'TeethUpper', 'Tongue'])
  const hit = await faced()
  assert.deepEqual(positions(hit), positions(engine), 'a face load applies the stored face rig')
  assert.equal(jobs, 1, 'and so reuses the weights of the geometry it skins')
  // the face looks along +z with +x its left, so the eye bones rest unturned, computed or read from the cache
  for (const result of [engine, hit]) assertEyeFrame(result, new Quaternion())
  // other parts reuse the stored face rig, which places whichever parts a load adds, but skin anew
  const custom = await new CachedRigLoader().loadAsync({
    object: hatted,
    skeleton: [
      { name: 'Head', position: [0, 1.55, 0] },
      { name: 'Top', parent: 'Head', position: [0, 1.8, 0] },
      { name: 'HatBone', parent: 'Head', position: [0, 1.9, 0], pieces: [hatPiece.index] },
    ],
    resolution: 16,
    face: {
      landmarks,
      head: 'Head',
      parts: () => {
        const part = (name: string, size: number, material = new MeshStandardMaterial()) => Object.assign(new Mesh(new SphereGeometry(size, 12, 8), material), { name })
        return new Group().add(part('TeethUpper', 0.01), part('TeethLower', 0.01), part('Tongue', 0.01), part('Eye', 1, new MeshStandardMaterial({ name: 'Iris' })))
      },
    },
  })
  assert.equal(jobs, 2)
  const skinned = (result: RigResult, name: string) => {
    const mesh = result.object.getObjectByName(name)
    assert.ok(mesh instanceof SkinnedMesh)
    return mesh
  }
  assert.deepEqual(skinned(custom, 'Face').geometry.getAttribute('position').array, skinned(engine, 'Face').geometry.getAttribute('position').array)
  assert.equal(skinned(custom, 'EyeLeft').geometry.getAttribute('position').count, new SphereGeometry(1, 12, 8).getAttribute('position').count)
  const size = (result: RigResult) => new Box3().setFromObject(skinned(result, 'EyeLeft')).getSize(new Vector3()).x
  assert.ok(Math.abs(size(custom) - size(engine)) < 0.01 * size(engine), 'the eyeball takes the packaged one\'s place')
  const iris = (result: RigResult) => [skinned(result, 'EyeLeft').material].flat().find((material) => material.name === 'Iris')
  const [authored, packaged] = [iris(custom), iris(engine)]
  assert.ok(authored instanceof MeshStandardMaterial && packaged instanceof MeshStandardMaterial)
  assert.equal(authored.color.getHex(), 0xffffff, 'the parts keep their materials as authored')
  // the eyeball is at least a human one and its iris a human size: 7.38 mm across the gaze, which looks along +z
  const eye = skinned(engine, 'EyeLeft'), center = engine.skeleton.getBoneByName('LeftEye')?.getWorldPosition(new Vector3())
  const ball: BufferGeometry = eye.geometry
  const irisGroup = ball.groups.find((group) => [eye.material].flat()[group.materialIndex ?? 0] === packaged)
  const index = ball.getIndex()
  assert.ok(center && irisGroup && index)
  const offsets = Array.from({ length: irisGroup.count }, (_, k) => new Vector3().fromBufferAttribute(ball.getAttribute('position'), index.getX(irisGroup.start + k)).sub(center))
  assert.ok(offsets.every((offset) => offset.length() > 0.99 * EYEBALL), 'the eyeball is at least a human one')
  const across = Math.max(...offsets.map((offset) => Math.hypot(offset.x, offset.y)))
  assert.ok(Math.abs(across - 0.00738) < 0.0003, `the iris keeps a human size, not ${across}`)
  custom.dispose()
  engine.dispose()
  hit.dispose()

  // the same head in the same place, scaled by its container or by its mesh, rigs alike but stores its edit apart, as
  // the edit is in the meshes' coordinates; a turned container keys alike in an engine whose sin and cos round otherwise,
  // and that engine applies the stored face rig rather than its own math
  const container = new Group()
  container.rotation.y = Math.PI / 2
  container.scale.setScalar(2)
  container.updateMatrix()
  const place = (p: readonly number[]) => new Vector3(p[0], p[1], p[2]).applyMatrix4(container.matrix).toArray()
  const placedLandmarks = { ...landmarks }
  for (const name of ALL) placedLandmarks[name] = place(landmarks[name])
  const placed = (object: () => Object3D) => new CachedRigLoader().loadAsync({
    object,
    skeleton: [{ name: 'Head', position: place([0, 1.55, 0]) }, { name: 'Top', parent: 'Head', position: place([0, 1.8, 0]) }],
    resolution: 16,
    face: { landmarks: placedLandmarks, head: 'Head' },
  })
  const scaledGroup = () => {
    const group = new Group().add(new Mesh(geometry.clone(), new MeshStandardMaterial()))
    group.rotation.y = Math.PI / 2
    group.scale.setScalar(2)
    return group
  }
  const scaledMesh = () => {
    const mesh = new Mesh(geometry.clone(), new MeshStandardMaterial())
    mesh.scale.setScalar(2)
    const group = new Group().add(mesh)
    group.rotation.y = Math.PI / 2
    return group
  }
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
  const byGroup = await placed(scaledGroup)
  assert.equal(jobs, 3)
  assertEyeFrame(byGroup, turn)
  const [sin, cosine] = [Math.sin, Math.cos]
  Math.sin = (x) => sin(x) * (1 - Number.EPSILON / 2)
  Math.cos = (x) => cosine(x) * (1 - Number.EPSILON / 2)
  const reread = await placed(scaledGroup).finally(() => { [Math.sin, Math.cos] = [sin, cosine] })
  assert.equal(jobs, 3, 'a turn rounded otherwise reuses the face rig and weights')
  const byMesh = await placed(scaledMesh)
  assert.equal(jobs, 4, 'the same world geometry split differently between transforms is rigged apart')
  assertEyeFrame(byMesh, turn)
  const eyeCenter = (result: RigResult) => {
    const eye = result.object.getObjectByName('EyeLeft')
    assert.ok(eye instanceof Mesh)
    eye.updateWorldMatrix(true, false)
    return new Box3().setFromObject(eye).getCenter(new Vector3())
  }
  assert.ok(eyeCenter(byMesh).distanceTo(eyeCenter(byGroup)) < 1e-4, 'and so its eye sits where the other split puts it')
  assert.ok(eyeCenter(reread).distanceTo(eyeCenter(byGroup)) < 1e-6, 'the reused rig puts the eye where it was')
  for (const result of [byGroup, reread, byMesh]) result.dispose()

  // an already-skinned head, as auto-rigged models come, rigs in the pose its bones hold
  const skinnedHatted = () => {
    const armature = new Bone()
    armature.name = 'Head'
    const head = new SkinnedMesh(geometry.clone().translate(0, -1, 0), new MeshStandardMaterial())
    const count = head.geometry.getAttribute('position').count
    head.geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(count * 4), 4))
    head.geometry.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: count }, () => [1, 0, 0, 0]).flat(), 4))
    const group = new Group().add(head, hat.clone(), armature)
    head.bind(new Skeleton([armature]))
    armature.position.y = 1
    return group
  }
  const reskinned = await new CachedRigLoader().loadAsync({
    object: skinnedHatted,
    skeleton: [
      { name: 'Head', position: [0, 1.55, 0] },
      { name: 'Top', parent: 'Head', position: [0, 1.8, 0] },
      { name: 'HatBone', parent: 'Head', position: [0, 1.9, 0], pieces: [hatPiece.index] },
    ],
    resolution: 16,
    face: { landmarks, head: 'Head' },
  })
  assert.ok(reskinned.face?.shapes.includes('jawOpen'))
  assert.ok(reskinned.object.getObjectByName('Head_source') === undefined, 'the old armature is dropped')
  const reskinnedHat = reskinned.object.getObjectByName('Hat')
  assert.ok(reskinnedHat instanceof SkinnedMesh)
  const hatIndex = reskinnedHat.geometry.getAttribute('skinIndex')
  assert.equal(reskinned.skeleton.bones[hatIndex.getX(0)].name, 'HatBone', 'piece indices name the skinned model as created')
  reskinned.dispose()

  // the face rig reads the face's map, so the same head painted otherwise is rigged apart
  const mapped = geometry.clone()
  const corner = mapped.getAttribute('position')
  mapped.setAttribute('uv', new Float32BufferAttribute(Array.from({ length: corner.count }, (_, v) => [corner.getX(v) + 0.5, corner.getY(v) - 1.2]).flat(), 2))
  // skin with an iris of `rgb` painted over each eye
  const map = (rgb: number[]) => new DataTexture(Uint8Array.from({ length: 512 * 512 * 4 }, (_, i) => {
    const [u, v] = [(Math.floor(i / 4) % 512 + 0.5) / 512, (Math.floor(i / 2048) + 0.5) / 512]
    const iris = Math.min(Math.hypot(u - 0.532, v - 0.492), Math.hypot(u - 0.468, v - 0.492)) < 0.005
    return i % 4 === 3 ? 255 : (iris ? rgb : [200, 140, 110])[i % 4]
  }), 512, 512)
  // beside a prop whose texture the face rig never reads, and so neither keys nor needs to identify
  const prop = () => new Mesh(new SphereGeometry(0.05).translate(0.3, 1, 0), new MeshStandardMaterial({ map: new Texture() }))
  const painted = (rgb: number[], texture: Partial<DataTexture> = {}) => new CachedRigLoader().loadAsync({
    object: () => new Group().add(new Mesh(mapped.clone(), new MeshStandardMaterial({ map: Object.assign(map(rgb), texture) })), prop()),
    skeleton: [{ name: 'Head', position: [0, 1.55, 0] }, { name: 'Top', parent: 'Head', position: [0, 1.8, 0] }],
    resolution: 16,
    face: { landmarks, head: 'Head' },
  })
  const brown = await painted([120, 90, 60])
  const shifted = await painted([120, 90, 60], { offset: new Vector2(0.25, 0) })
  const repainted = (result: RigResult) => {
    const { material } = skinned(result, 'Face')
    assert.ok(material instanceof MeshStandardMaterial && material.map instanceof DataTexture)
    return material.map.image.data
  }
  assert.notDeepEqual(repainted(shifted), repainted(brown), 'and so is the same image sampled elsewhere, painted over elsewhere')
  await assert.rejects(painted([120, 90, 60], { flipY: true }), /flipped \(flipY\)/, 'a flipped map fails even when its unflipped twin is cached')
  for (const result of [brown, shifted]) result.dispose()

  console.log('face cache keys, engine stability, piece indices and parts ok')
} finally {
  Worker.prototype.postMessage = post
  process.chdir(cwd)
  await rm(directory, { recursive: true, force: true })
}
