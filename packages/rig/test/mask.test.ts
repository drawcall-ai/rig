import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as THREE from 'three'
import { CachedRigLoader, pose, type SkeletonBone } from '../dist/index.js'
import { checkMasks, cut, paint } from '../dist/skin/mask.js'
import { gather } from '../dist/measure/soup.js'
import { resolveSkeleton } from '../dist/skin/skeleton.js'
import { body, chains, makeDress } from './dress.js'
import { rigged } from './rigged.js'
import { makeCapsule } from './capsule.js'
import { computeWeights } from '../src/skin/weights.js'

const skeleton: SkeletonBone[] = [...body, ...chains]

// Strokes mix toward their value in order; falloff is a linear soft edge outside the shape.
{
  const positions = new Float32Array([0, 0.5, 0, 0, 0.95, 0, 0, 1.2, 0, 0.12, 0.3, 0])
  const [skirt] = paint({ skirt: [
    { box: [[-1, -1, -1], [1, 0.9, 1]], falloff: 0.1 },
    { capsule: [[0.12, 0.5, 0], [0.12, 0.07, 0]], radius: 0.05, value: 0 },
  ] }, positions)
  assert.deepEqual([...skirt.values].map((value) => +value.toFixed(3)), [1, 0.5, 0, 0])
}

// A mask value weighs its chains' solve against the body's: a vertex at 0.25 takes a quarter from the chains.
{
  const capsule = makeCapsule()
  const bones: SkeletonBone[] = [
    { name: 'low', position: [0, -0.9, 0] },
    { name: 'high', parent: 'low', position: [0, 0, 0] },
    { name: 'tip', parent: 'high', position: [0, 0.9, 0] },
    { name: 'flap', parent: 'low', position: [0.1, -0.2, 0], mask: 'flap' },
    { name: 'flap_end', parent: 'flap', position: [0.1, 0.6, 0] },
  ]
  const count = capsule.positions.length / 3
  const solve = (value: number) => computeWeights(capsule.positions, capsule.indices, bones, 32, {
    masks: {},
    painted: [{ name: 'flap', values: new Float32Array(count).fill(value) }],
    copies: new Uint32Array(),
  })
  const [chains, body, quarter] = [await solve(1), await solve(0), await solve(0.25)]
  const influences = (solution: typeof quarter, v: number) => {
    const map = new Map<number, number>()
    for (let k = 0; k < 4; k++) if (solution.skinWeights[v * 4 + k] > 0) map.set(solution.skinIndices[v * 4 + k], solution.skinWeights[v * 4 + k])
    return map
  }
  for (let v = 0; v < count; v++) {
    const expected = new Map<number, number>()
    for (const [part, share] of [[chains, 0.25], [body, 0.75]] as const) {
      for (const [bone, weight] of influences(part, v)) expected.set(bone, (expected.get(bone) ?? 0) + weight * share)
    }
    const top = [...expected].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4)
    const total = top.reduce((sum, [, weight]) => sum + weight, 0)
    const actual = influences(quarter, v)
    for (const [bone, weight] of top) assert.ok(Math.abs((actual.get(bone) ?? 0) - weight / total) < 1e-6, `vertex ${v} bone ${bone}`)
  }
}

// Several masks: a cut by one carries the others' values onto its copies, and where they overlap past 1 the body
// gets nothing.
{
  const twoMasks: SkeletonBone[] = [
    { name: 'low', position: [0, -0.9, 0] },
    { name: 'high', parent: 'low', position: [0, 0, 0] },
    { name: 'tip', parent: 'high', position: [0, 0.9, 0] },
    { name: 'front', parent: 'low', position: [0, -0.2, 0.1], mask: 'front' },
    { name: 'front_end', parent: 'front', position: [0, 0.6, 0.1] },
    { name: 'back', parent: 'low', position: [0, -0.2, -0.1], mask: 'back' },
    { name: 'back_end', parent: 'back', position: [0, 0.6, -0.1] },
  ]
  const soup = gather(new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 4, 4, 4))))
  const painted = paint({ front: [{ box: [[-1, -1, -1], [1, 0, 1]] }], back: [{ box: [[-1, -1, -1], [0, 1, 1]] }] }, soup.positions)
  const split = cut(soup.positions, soup.indices, soup.offsets, painted)
  for (const { values } of split.painted) {
    assert.ok(values.every((value) => value >= 0 && value <= 1), 'every vertex, copies included, has each mask')
    for (let t = 0; t < split.indices.length; t += 3) {
      const corners = [0, 1, 2].map((c) => values[split.indices[t + c]])
      assert.ok(!(corners.includes(0) && corners.includes(1)), 'no triangle spans a hard edge of either mask')
    }
  }
  const capsule = makeCapsule()
  const count = capsule.positions.length / 3
  const overlap = await computeWeights(capsule.positions, capsule.indices, twoMasks, 32, {
    masks: {},
    painted: ['front', 'back'].map((name) => ({ name, values: new Float32Array(count).fill(0.6) })),
    copies: new Uint32Array(),
  })
  const high = twoMasks.findIndex((bone) => bone.name === 'high')
  for (let v = 0; v < count; v++) {
    const weights = [0, 1, 2, 3].map((k) => overlap.skinWeights[v * 4 + k])
    assert.ok(Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 1) < 1e-6)
    assert.ok([0, 1, 2, 3].every((k) => overlap.skinWeights[v * 4 + k] === 0 || overlap.skinIndices[v * 4 + k] !== high), 'masks past 1 leave the body nothing')
  }
}

// Masks and masked chains must name each other, and chains need an anchor.
{
  assert.throws(() => checkMasks({}, skeleton), /bones use mask "skirt", but no strokes paint it/)
  assert.throws(() => checkMasks({ skirt: [], cape: [] }, skeleton), /mask "cape" moves no bones/)
  const both = { box: [[0, 0, 0], [1, 1, 1]], capsule: [[0, 0, 0], [0, 1, 0]], radius: 1 }
  assert.throws(() => Reflect.apply(checkMasks, undefined, [{ skirt: [both] }, skeleton]), /exactly one of box or capsule/)
  assert.throws(() => checkMasks({ skirt: [{ box: [[0, 1, 0], [1, 0, 1]] }] }, skeleton), /min exceeds max/)
  assert.throws(() => checkMasks({ skirt: [{ capsule: [[0, NaN, 0], [0, 1, 0]], radius: 1 }] }, skeleton), /must be finite/)
  assert.throws(() => resolveSkeleton([{ name: 'Root', position: [0, 0, 0], mask: 'skirt' }]), /no parent to anchor it/)
  assert.throws(() => resolveSkeleton([
    { name: 'Root', position: [0, 0, 0] },
    { name: 'Tip', parent: 'Root', position: [0, 1, 0] },
    { name: 'Hem', parent: 'Root', position: [1, 0, 0], mask: 'skirt' },
  ]), /mask "skirt" has no deforming bone/)
}

// A cut skirt loads from the cache as computed: the hard edge at the boots cuts without removing triangles,
// the skirt takes weights only from its chains and their anchor, its filled inside does not join the boots, and the legs
// no longer move it. A rigid strip one or two vertices larger than the dress stays piece 0, although the cut's copies
// make the dress larger.
const directory = await mkdtemp(join(tmpdir(), 'rig-mask-'))
const cwd = process.cwd()
try {
  process.chdir(directory)
  const dress = makeDress()
  const columns = Math.floor(dress.positions.length / 6) + 1
  const strip = new THREE.BufferGeometry()
  strip.setAttribute('position', new THREE.BufferAttribute(Float32Array.from({ length: columns * 6 }, (_, i) => {
    const [v, axis] = [Math.floor(i / 3), i % 3]
    return [1 + (v % columns) * 0.001, 1 + Math.floor(v / columns) * 0.01, 0][axis]
  }), 3))
  strip.setIndex(Array.from({ length: columns - 1 }, (_, i) => [i, i + 1, columns + i, i + 1, columns + i + 1, columns + i]).flat())
  const load = () => new CachedRigLoader().loadAsync({
    object: () => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(dress.positions.slice(), 3))
      geometry.setIndex(new THREE.BufferAttribute(dress.indices.slice(), 1))
      const material = new THREE.MeshBasicMaterial()
      return new THREE.Group().add(new THREE.Mesh(geometry, material), new THREE.Mesh(strip.clone(), material))
    },
    skeleton: [...skeleton, { name: 'Prop', parent: 'Hips', position: [1, 1, 0], pieces: [0] }],
    resolution: 64,
    mask: {
      skirt: [
        { box: [[-0.5, -0.1, -0.5], [0.5, 0.9, 0.5]], falloff: 0.1 },
        ...[0.12, -0.12].map((x) => ({ capsule: [[x, 0.5, 0], [x, 0.045, 0.15]], radius: 0.075, value: 0 } as const)),
      ],
    },
  })
  const computed = await load()
  assert.ok((await readdir(directory, { recursive: true })).some((file) => file.endsWith('.bin')), 'the first load saves its weights')
  const rig = await load()
  const [mesh, prop] = rig.object.children.filter((node) => node instanceof THREE.SkinnedMesh)
  const solved = computed.object.children.find((node) => node instanceof THREE.SkinnedMesh)
  assert.ok(solved)
  const bound = mesh.geometry
  assert.deepEqual(bound.getAttribute('skinWeight').array, solved.geometry.getAttribute('skinWeight').array, 'the cache holds the cut rig')
  const count = bound.getAttribute('position').count
  assert.ok(count > dress.positions.length / 3, 'the hard edge copies vertices')
  assert.equal(bound.getIndex()?.count, dress.indices.length, 'cutting removes no triangles')
  assert.ok(count > columns * 2, 'the copies make the dress the larger piece')
  const propBone = prop.skeleton.bones.findIndex((bone) => bone.name === 'Prop')
  assert.ok(Array.from(prop.geometry.getAttribute('skinIndex').array).every((index, i) => i % 4 > 0 || index === propBone), 'piece 0 is the strip')

  const names = mesh.skeleton.bones.map((bone) => bone.name)
  const ids = bound.getAttribute('skinIndex')
  const weights = bound.getAttribute('skinWeight')
  const share = (v: number, test: (name: string) => boolean) => {
    let sum = 0
    for (let k = 0; k < 4; k++) if (test(names[ids.getComponent(v, k)])) sum += weights.getComponent(v, k)
    return sum
  }
  const skirt = (name: string) => name.startsWith('Skirt')
  const leg = (name: string) => /Leg|Foot/.test(name)
  const position = bound.getAttribute('position')
  for (let v = 0; v < count; v++) {
    if (position.getY(v) > 1) assert.equal(share(v, skirt), 0, 'vertices above the mask ignore the chains')
    if (position.getY(v) < 0.3) {
      assert.ok(share(v, skirt) === 0 || share(v, leg) === 0, 'the hem and boots do not share weights')
      const crossed = Math.min(share(v, (name) => name.startsWith('Left')), share(v, (name) => name.startsWith('Right')))
      assert.ok(crossed < 0.05, 'the skirt between the boots does not join their legs')
    }
  }

  const skinned = () => {
    mesh.updateMatrixWorld(true)
    return Array.from({ length: count }, (_, v) => mesh.applyBoneTransform(v, new THREE.Vector3().fromBufferAttribute(position, v)))
  }
  const rest = skinned()
  pose(rig.object, { rotations: { LeftUpLeg: [-0.6, 0, 0], RightUpLeg: [0.45, 0, 0], RightLeg: [0.5, 0, 0] } })
  const posed = skinned()
  for (let v = 0; v < count; v++) {
    if (share(v, (name) => skirt(name) || name === 'Hips') > 0.999) {
      assert.ok(posed[v].distanceTo(rest[v]) < 1e-5, 'striding legs leave the skirt in place')
    }
  }
  computed.dispose()
  rig.dispose()
} finally {
  process.chdir(cwd)
  await rm(directory, { recursive: true, force: true })
}

// A cut keeps every triangle's corners: mirrored and non-indexed meshes with normals and uvs come out as unmasked.
{
  const scene = () => {
    const material = new THREE.MeshBasicMaterial()
    const mirrored = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2), material)
    mirrored.scale.x = -1
    const loose = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1, 2, 2, 2).toNonIndexed(), material)
    loose.position.x = 2
    return new THREE.Group().add(mirrored, loose)
  }
  const bones = (mask?: string): SkeletonBone[] => [
    { name: 'Root', position: [0, -0.4, 0] },
    { name: 'Top', parent: 'Root', position: [0, 0.4, 0] },
    { name: 'Flap', parent: 'Root', position: [2, 0.3, 0], ...(mask ? { mask } : {}) },
    { name: 'Flap_End', parent: 'Flap', position: [2, -0.3, 0] },
  ]
  const plain = scene()
  const cut = scene()
  await rigged(plain, bones(), 32)
  await rigged(cut, bones('flap'), 32, { flap: [{ box: [[-1, -1, -1], [3, 0, 1]] }] })
  const meshes = (object: THREE.Object3D) => object.children.filter((node) => node instanceof THREE.SkinnedMesh)
  for (const [before, after] of meshes(plain).map((mesh, m) => [mesh, meshes(cut)[m]])) {
    assert.ok(after.geometry.getAttribute('position').count > before.geometry.getAttribute('position').count, 'the hard edge copies vertices')
    const corners = (geometry: THREE.BufferGeometry) => {
      const index = geometry.getIndex()
      const count = index ? index.count : geometry.getAttribute('position').count
      return Array.from({ length: count }, (_, k) => {
        const v = index ? index.getX(k) : k
        return ['position', 'normal', 'uv'].flatMap((name) => {
          const attribute = geometry.getAttribute(name)
          return Array.from({ length: attribute.itemSize }, (_, c) => attribute.getComponent(v, c))
        })
      })
    }
    assert.deepEqual(corners(after.geometry), corners(before.geometry), 'corners keep their order, winding and attributes')
  }
  const box = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
  await assert.rejects(rigged(box, [
    { name: 'Root', position: [0, 0, 0], pieces: [] },
    { name: 'Flap', parent: 'Root', position: [0, 0.3, 0], mask: 'flap' },
    { name: 'Flap_End', parent: 'Flap', position: [0, -0.3, 0] },
  ], 32, { flap: [{ box: [[-1, -1, -1], [1, 0, 1]] }] }), /every deforming bone is masked/)
}

console.log('masks paint, validate, cut, cache and confine skirt weights')
