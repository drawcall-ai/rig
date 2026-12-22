import assert from 'node:assert/strict'
import * as THREE from 'three'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { pick, pieces, section } from '../dist/index.js'
import { bone } from '../dist/bone.js'
import { rigged } from './rigged.js'
import { gather } from '../dist/measure/soup.js'
import { solid } from '../dist/measure/solid.js'
import { pose } from '../dist/pose.js'
import { weights } from '../dist/weights.js'
import { makeCapsule } from './capsule.js'

// World-space measurements refresh ancestors even when the caller passes a nested container.
{
  const parent = new THREE.Group()
  const nested = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  parent.add(nested.add(mesh))
  parent.position.x = 10
  assert.deepEqual(pieces(nested)[0].center, [10, 0, 0])
  parent.position.x = 20
  assert.deepEqual(pieces(nested)[0].center, [20, 0, 0])
  mesh.geometry.dispose()
  mesh.material.dispose()
}

// Refreshing ancestors must also run SkinnedMesh's bind-matrix update hook.
{
  const parent = new THREE.Group()
  const model = new THREE.Group()
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  parent.add(model.add(mesh))
  const root = bone('rigid', [0, 0, 0])
  root.userData.pieces = [0]
  await rigged(model, root, 16)
  model.position.x = 10
  assert.deepEqual(pieces(model)[0].center, [10, 0, 0])
  parent.position.x = 20
  assert.deepEqual(pieces(model)[0].center, [30, 0, 0])
  model.traverse((node) => {
    if (node instanceof THREE.Mesh) node.geometry.dispose()
  })
  mesh.geometry.dispose()
  mesh.material.dispose()
}

// Capsules y in [-1, 1], instanced twice under a transformed parent, one mirrored
{
  const capsule = makeCapsule()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(capsule.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(capsule.indices, 1))
  const material = new THREE.MeshBasicMaterial()
  const scene = new THREE.Group()
  const parent = new THREE.Group()
  parent.position.set(0, 2, 0)
  parent.scale.setScalar(2)
  const left = new THREE.Mesh(geometry, material)
  left.position.set(-1, 0, 0)
  const right = new THREE.Mesh(geometry, material)
  right.position.set(1, 0, 0)
  right.scale.set(-1, 1, 1)
  parent.add(left, right)
  scene.add(parent)
  scene.updateMatrixWorld(true)
  const before = new THREE.Box3().setFromObject(scene)

  assert.equal(pieces(scene).length, 2, 'two separate capsules')
  const leftLow = bone('leftLow', [-2, 0.3, 0])
  const leftHigh = bone('leftHigh', [-2, 2, 0], leftLow)
  // A joint past the segment lets it spread twist; it takes no weights
  const leftTop = bone('leftTop', [-2, 3.7, 0], leftHigh)
  leftTop.userData.pieces = []
  bone('leftTop_end', [-2, 3.9, 0], leftTop)
  // The right capsule is one rigid piece
  const prop = bone('prop', [2, 2, 0], leftLow)
  prop.userData.pieces = [pieces(scene).find((p) => p.center[0] > 0)?.index]

  const report = await rigged(scene, leftLow, 64)
  assert.deepEqual(report.warnings, [])
  const byName = new Map(report.bones.map((b) => [b.name, b]))
  assert.equal(byName.get('leftTop')?.vertices, 0, 'joints without a segment get no weights')
  assert.equal(byName.get('prop')?.vertices, capsule.positions.length / 3, 'prop owns the right capsule whole')
  for (const name of ['leftLow', 'leftHigh']) assert.ok((byName.get(name)?.vertices ?? 0) > 500, `${name} drives the left capsule`)

  const skinned: THREE.SkinnedMesh[] = []
  scene.traverse((node) => node instanceof THREE.SkinnedMesh && skinned.push(node))
  assert.equal(skinned.length, 2)
  assert.ok(skinned.every((mesh) => mesh.parent === scene && mesh.skeleton === skinned[0].skeleton))
  const after = new THREE.Box3().setFromObject(scene)
  assert.ok(after.min.distanceTo(before.min) < 1e-4 && after.max.distanceTo(before.max) < 1e-4, 'bind pose = input pose')
  const originalColors = new THREE.BufferAttribute(new Float32Array(capsule.positions.length).fill(0.25), 3)
  skinned[0].geometry.setAttribute('color', originalColors)
  const materials = skinned.map((mesh) => mesh.material)
  let originalDisposals = 0
  material.addEventListener('dispose', () => originalDisposals++)
  const restore = weights(scene)
  let diagnosticDisposals = 0
  for (const mesh of skinned) {
    assert.ok(mesh.material instanceof THREE.MeshBasicMaterial)
    assert.equal(mesh.material.vertexColors, true)
    mesh.material.addEventListener('dispose', () => diagnosticDisposals++)
  }
  assert.notEqual(skinned[0].geometry.getAttribute('color'), originalColors)
  restore()
  restore()
  assert.equal(diagnosticDisposals, 2, 'diagnostic materials disposed exactly once')
  assert.equal(originalDisposals, 0, 'source material remains owned by the model')
  skinned.forEach((mesh, index) => assert.equal(mesh.material, materials[index]))
  assert.equal(skinned[0].geometry.getAttribute('color'), originalColors)
  assert.equal(skinned[1].geometry.getAttribute('color'), undefined)
  assert.throws(() => weights(scene, 'missing'), /weights names unknown bone/)
  const sharedGeometry = skinned[0].geometry
  const clones = [new THREE.SkinnedMesh(sharedGeometry, material), new THREE.SkinnedMesh(sharedGeometry, material)]
  for (const clone of clones) clone.bind(skinned[0].skeleton)
  const group = new THREE.Group().add(...clones)
  const restoreShared = weights(group)
  let geometryDisposals = 0
  for (const clone of clones) {
    assert.notEqual(clone.geometry, sharedGeometry, 'diagnostics own their geometry')
    clone.geometry.addEventListener('dispose', () => geometryDisposals++)
  }
  assert.equal(sharedGeometry.getAttribute('color'), originalColors, 'shared source colors are untouched')
  restoreShared()
  restoreShared()
  assert.equal(geometryDisposals, 2, 'diagnostic geometries disposed exactly once')
  assert.ok(clones.every((clone) => clone.geometry === sharedGeometry))
  assert.equal(sharedGeometry.getAttribute('color'), originalColors, 'shared colors restored')

  // Sweep a transformed sleeve through a half turn, including a change of quaternion sign.
  const copy = clone(scene)
  const joint = copy.getObjectByName('leftHigh')
  const sleeve = copy.children.find((node) => node instanceof THREE.SkinnedMesh)
  assert.ok(joint instanceof THREE.Bone && sleeve instanceof THREE.SkinnedMesh)
  const barrel = Array.from({ length: capsule.positions.length / 3 }, (_, v) => v)
    .filter((v) => Math.abs(capsule.positions[v * 3 + 1]) < 0.6)
  let previous: THREE.Vector3[] = []
  for (const degrees of [179, 180, -179]) {
    joint.rotation.y = degrees * Math.PI / 180
    copy.updateMatrixWorld(true)
    const points = barrel.map((v) => sleeve.getVertexPosition(v, new THREE.Vector3()))
    points.forEach((point, i) => {
      const radius = Math.hypot(point.x + 2, point.z)
      assert.ok(radius > 0.5 && radius < 0.601, `twisted sleeve radius ${radius} at ${degrees}°`)
      if (previous.length) assert.ok(point.distanceTo(previous[i]) < 0.012, 'continuous across 180°')
    })
    previous = points
  }
  // Complete the turn without resetting the rig. The sleeve must unwind on its own.
  for (const degrees of [-135, -90, -45, 0]) {
    joint.rotation.y = degrees * Math.PI / 180
    copy.updateMatrixWorld(true)
  }
  for (const v of barrel) {
    const rest = skinned[0].getVertexPosition(v, new THREE.Vector3())
    assert.ok(sleeve.getVertexPosition(v, new THREE.Vector3()).distanceTo(rest) < 1e-5)
  }

  console.log('capsule scene ok')
}

// A head turns as one piece from its falloff up, while the neck still blends into it below
{
  const geometry = new THREE.CapsuleGeometry(0.3, 1.4, 10, 36, 34)
  const model = new THREE.Group().add(new THREE.Mesh(geometry))
  await rigged(model, [
    { name: 'Chest', position: [0, -0.9, 0] },
    { name: 'Neck', parent: 'Chest', position: [0, -0.4, 0] },
    { name: 'Head', parent: 'Neck', position: [0, 0, 0], falloff: 0.15 },
    { name: 'Head_End', parent: 'Head', position: [0, 0.9, 0] },
  ], 64)
  pose(model, { rotations: { Head: [0, 0.8, 0] } })
  const [skinned] = model.children.filter((child) => child instanceof THREE.SkinnedMesh)
  const drifts = Array.from({ length: geometry.attributes.position.count }, (_, v) => {
    const rest = new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, v)
    const posed = skinned.getVertexPosition(v, new THREE.Vector3())
    return { y: rest.y, drift: posed.distanceTo(rest.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.8)) }
  })
  assert.ok(drifts.every(({ y, drift }) => y < 0.2 || drift < 1e-6), 'the head follows its joint exactly')
  assert.ok(drifts.some(({ y, drift }) => y > 0.05 && drift > 0.01), 'the neck blends into the falloff')
}

// Low-poly tube with vertex rings at y = 0..4: flat caps (the top one on the bounding plane) must fill the
// solid, and a joint with no ring before the next one gets a suggested position that fixes it
{
  const tube = () => {
    const geometry = new THREE.CylinderGeometry(0.3, 0.3, 4, 8, 4)
    geometry.translate(0, 2, 0)
    return new THREE.Group().add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))
  }
  const [cut, above] = section(tube(), [{ y: 2 }, { y: 5 }], 64)
  const [inside] = cut.regions
  assert.ok(cut.axis === 'y' && Math.abs(cut.value - 2) < 0.1, `cut at the layer containing y = 2: ${cut.value}`)
  assert.ok(inside && inside.cells > 60, `tube interior is filled (${inside?.cells} cells)`)
  assert.deepEqual(above, { axis: 'y', value: 5, regions: [] }, 'a plane above the tube misses: no regions, the requested value')
  const [, across] = section(tube(), [{ y: 2 }, { x: 0 }], 64)
  assert.ok(across.axis === 'x' && across.regions.length === 1, 'planes may mix axes')
  assert.throws(() => Reflect.apply(section, undefined, [tube(), [{ y: 2 }, { x: 0, y: 2 }]]), /section: plane 1 must name exactly one axis, e\.g\. \{ y: 0\.5 \}/)
  assert.throws(() => Reflect.apply(section, undefined, [tube(), [null]]), /section: plane 0 must name exactly one axis/)
  assert.throws(() => Reflect.apply(section, undefined, [tube(), { y: 2 }]), /section takes a non-empty list of planes/)
  assert.throws(() => section(tube(), []), /section takes a non-empty list of planes/)

  const rig = (midY: number) => {
    const root = bone('root', [0, 0.05, 0])
    bone('end', [0, 3.95, 0], bone('top', [0, 1.3, 0], bone('mid', [0, midY, 0], root)))
    return root
  }
  const stuck = await rigged(tube(), rig(1.1), 64)
  const hint = stuck.warnings.find((w) => w.startsWith('bone "mid"'))?.match(/between its joint and "top"'s.*With its joint at about \[([^\]]+)\]/)
  assert.ok(hint, `warning suggests a position: ${stuck.warnings}`)
  const suggested = Number(hint[1].split(',')[1])
  const fixed = await rigged(tube(), rig(suggested), 64)
  assert.deepEqual(fixed.warnings, [], 'following the suggestion clears the warning')
  assert.ok(fixed.closed, 'welded across its UV seam, the capped cylinder is closed')
  // On a coarse grid a bone without vertices and without a ring gap gets the grouped warning with sizes in voxels
  const coarse = await rigged(tube(), rig(1.1), 16)
  assert.ok(
    coarse.warnings.some((w) => /^"root" get no vertices of their own at resolution 16 .*: their parts are about \d+ voxels thick/.test(w)),
    `grouped warning: ${coarse.warnings}`,
  )

  assert.throws(() => section(tube(), [{ y: 2 }], 0.5), /resolution must be a positive integer/)

  // Replacing an old armature keeps what hangs off it in place
  const rerigged = tube()
  const oldBone = new THREE.Bone()
  oldBone.position.set(0, 1, 0)
  const marker = new THREE.Object3D()
  marker.position.set(0, 1, 0)
  oldBone.add(marker)
  rerigged.add(oldBone)
  rerigged.updateMatrixWorld(true)
  const newRoot = rig(suggested)
  await rigged(rerigged, newRoot, 64)
  assert.equal(oldBone.parent, null, 'old bone removed')
  assert.ok(marker.parent === rerigged && newRoot.parent === rerigged, 'its other children kept beside the new root')
  assert.ok(marker.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(0, 2, 0)) < 1e-9, 'in place')

  assert.throws(() => pose(tube(), { rotations: {} }), /posing needs a rigged scene/)

  // Rotations apply in each bone's bind frame (the root's is turned by its turned model), and the bind pose puts
  // every joint back where it was bound
  const turned = tube()
  turned.rotation.y = 0.5
  const root = rig(suggested)
  await rigged(turned, root, 64)
  const top = root.getObjectByName('top')
  assert.ok(top)
  const joints = () => ['root', 'mid', 'top', 'end'].map((name) => turned.getObjectByName(name)?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(NaN))
  const bound = joints()
  pose(turned, {})
  joints().forEach((joint, i) => assert.ok(joint.distanceTo(bound[i]) < 1e-6, `joint ${i} at its bind position`))
  const bind = root.quaternion.clone()
  assert.ok(bind.angleTo(new THREE.Quaternion()) > 0.4, 'the root binds turned')
  pose(turned, { rotations: { root: [0.3, 0, 0] } })
  const expected = bind.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0, 0)))
  assert.ok(root.quaternion.angleTo(expected) < 1e-6, 'rotation in the bind frame')
  const target = new THREE.Vector3(2, 2, 3)
  pose(turned, { rotations: { root: [0, 0.3, 0] }, targets: { top: target.toArray() } })
  const end = turned.getObjectByName('end')
  assert.ok(end)
  const joint = top.getWorldPosition(new THREE.Vector3())
  const direction = end.getWorldPosition(new THREE.Vector3()).sub(joint)
  assert.ok(direction.angleTo(target.clone().sub(joint)) < 1e-6, 'target applied after parent rotation')
  assert.throws(() => pose(turned, { rotations: { missing: [0, 0, 0] } }), /pose names unknown bone/)
  console.log('tube ok: suggested y', suggested)
}

// Two boxes stacked along y with a gap: a pick crosses both, nearest the camera first, with their thickness
{
  const box = (y: number, height: number) => new THREE.Mesh(new THREE.BoxGeometry(1, height, 1).translate(0, y, 0), new THREE.MeshBasicMaterial())
  const scene = new THREE.Group().add(box(0.5, 1), box(2.75, 0.5))
  const near = (a: readonly number[], b: number[], what: string) => assert.ok(a.every((n, i) => Math.abs(n - b[i]) < 0.1), `${what}: ${a} vs ${b}`)
  const [down] = pick(scene, { camera: '+y' }, [{ x: 0.1, z: -0.2 }], 64)
  assert.equal(down.length, 2, 'two spans from above')
  near(down[0].enter, [0.1, 3, -0.2], 'enters the top box at its top')
  near(down[0].exit, [0.1, 2.5, -0.2], 'leaves it at its bottom')
  near(down[1].center, [0.1, 0.5, -0.2], 'the lower box second')
  near([down[0].thickness, down[1].thickness], [0.5, 1], 'thickness')
  const [up] = pick(scene, { camera: '-y' }, [{ x: 0.1, z: -0.2 }], 64)
  near(up[0].enter, [0.1, 0, -0.2], 'from below the lower box comes first')
  // One list per point, in order: the gap between the boxes, then the top box, then beside them
  const [gap, top, beside] = pick(scene, { camera: '+x' }, [{ y: 1.5, z: 0 }, { y: 2.75, z: 0 }, { y: 2.75, z: 5 }], 64)
  assert.deepEqual([gap.length, top.length, beside.length], [0, 1, 0], 'results follow the points')
  // Offsets on both grid axes, each outside the box on the other axis, so swapping them misses
  const [side] = pick(scene, { camera: '+z' }, [{ x: 0.3, y: 2.6 }], 64)
  assert.equal(side.length, 1, 'from +z: the top box only')
  near(side[0].enter, [0.3, 2.6, 0.5], 'enters it at its +z face')
  const [back] = pick(scene, { camera: '-x' }, [{ y: 0.7, z: 0.2 }], 64)
  assert.equal(back.length, 1, 'from -x: the lower box only')
  near(back[0].enter, [-0.5, 0.7, 0.2], 'enters it at its -x face')
  assert.throws(() => pick(scene, { camera: '+y' }, [{ x: 0, z: 0 }, { x: 0, y: 0 }]), /pick: point 1: camera \+y looks along y; give x and z/)
  assert.throws(() => Reflect.apply(pick, undefined, [scene, { camera: '-z' }, [{ x: 0 }]]), /point 0: camera -z looks along z; give x and y/)
  assert.throws(() => Reflect.apply(pick, undefined, [scene, { camera: '+y' }, { x: 0, z: 0 }]), /pick takes a non-empty list of points, e\.g\. pick\(scene, \{ camera: '\+y' \}, \[\{ x: 0\.1, z: 0\.2 \}\]\)/)
  assert.throws(() => pick(scene, { camera: '+y' }, []), /pick takes a non-empty list of points/)
  assert.throws(() => Reflect.apply(pick, undefined, [scene, { camera: '+x' }, [null]]), /pick: point 0: camera \+x looks along x; give y and z, e\.g\. \{ y: 0\.1, z: 0\.2 \}; got null/)
  assert.throws(() => Reflect.apply(pick, undefined, [scene, { camera: 'persp' }, [{ x: 0, y: 0 }]]), /unknown camera "persp"/)
  assert.throws(() => Reflect.apply(pick, undefined, [scene, { camera: '+y', rotations: {} }, [{ x: 0, z: 0 }]]), /the view takes only camera, got rotations/)
  assert.throws(() => pick(scene, { camera: '-z' }, [{ x: 0, y: 0 }], 0), /resolution must be a positive integer, e\.g\. pick\(scene, \{ camera: '-z' \}, \[\{ x: 0\.1, y: 0\.2 \}\], 256\)/)

  // A sweep returns one result per point, each the spans a single pick gives it
  const row = Array.from({ length: 50 }, (_, i) => ({ x: -0.6 + (1.2 * i) / 49, z: 0 }))
  const sweep = pick(scene, { camera: '+y' }, row, 64)
  assert.equal(sweep.length, 50, 'one result per point')
  assert.deepEqual(sweep[25], pick(scene, { camera: '+y' }, [row[25]], 64)[0], 'the same spans as a single pick')
  assert.ok(sweep[0].length === 0 && sweep[25].length === 2, 'the row runs from beside the boxes across both')
  console.log('pick ok')
}


// An articulated rigid model needs only piece assignments, not artificial deforming segments or end bones.
{
  const model = () => new THREE.Group().add(
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()),
    new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(3, 0, 0), new THREE.MeshBasicMaterial()),
  )
  const scene = model()
  const root = bone('body', [0, 0, 0])
  root.userData.pieces = [0]
  const arm = bone('arm', [2, 0, 0], root)
  arm.userData.pieces = [1]
  // This grid would be impossible to allocate: explicit rigid assignments bypass voxelization.
  const report = await rigged(scene, root, 1_000_000)
  assert.deepEqual(report.warnings, [])
  assert.deepEqual(report.bones.map(({ name, inside, vertices, weighted }) => ({ name, inside, vertices, weighted })), [
    { name: 'body', inside: 0, vertices: 24, weighted: 24 },
    { name: 'arm', inside: 0, vertices: 24, weighted: 24 },
  ])
  const meshes: THREE.SkinnedMesh[] = []
  scene.traverse((object) => { if (object instanceof THREE.SkinnedMesh) meshes.push(object) })
  assert.equal(meshes.length, 2)
  for (const mesh of meshes) {
    const values = mesh.geometry.getAttribute('skinWeight')
    for (let vertex = 0; vertex < values.count; vertex++) {
      assert.deepEqual([values.getX(vertex), values.getY(vertex), values.getZ(vertex), values.getW(vertex)], [1, 0, 0, 0])
    }
  }
  pose(scene, { rotations: { arm: [0, 0, Math.PI / 2] } })
  const moving = meshes.find((mesh) => mesh.geometry.getAttribute('skinIndex').getX(0) === 1)
  assert.ok(moving)
  const center = new THREE.Vector3()
  const positions = moving.geometry.getAttribute('position')
  for (let vertex = 0; vertex < positions.count; vertex++) {
    center.add(moving.applyBoneTransform(vertex, new THREE.Vector3().fromBufferAttribute(positions, vertex)))
  }
  center.divideScalar(positions.count)
  assert.ok(center.distanceTo(new THREE.Vector3(2, 1, 0)) < 1e-6, 'rigid arm rotates as one piece')

  const incomplete = bone('body', [0, 0, 0])
  incomplete.userData.pieces = [0]
  await assert.rejects(rigged(model(), incomplete), /rigid skeleton leaves 24 vertices unassigned; assign every model piece/)
  await assert.rejects(rigged(model(), bone('body', [0, 0, 0])), /no deforming bone or rigid piece assignments/)
  const duplicate = bone('body', [0, 0, 0])
  duplicate.userData.pieces = [0, 1]
  bone('arm', [2, 0, 0], duplicate).userData.pieces = [1]
  await assert.rejects(rigged(model(), duplicate), /piece 1 is assigned to both "body" and "arm"/)
  console.log('fully rigid rigs bind all pieces without voxelization and reject unassigned geometry')
}

// A skeleton given as data is built and bound as CachedRigLoader does; three's own lookup finds the bound bones
{
  const capsule = makeCapsule()
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(capsule.positions, 3))
  geometry.setIndex(new THREE.BufferAttribute(capsule.indices, 1))
  const model = new THREE.Group().add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()))
  await rigged(model, [
    { name: 'low', position: [0, -0.9, 0] },
    { name: 'high', parent: 'low', position: [0, 0, 0] },
    { name: 'tip', parent: 'high', position: [0, 0.9, 0] },
  ], 32)
  const high = model.getObjectByName('high')
  let bound: THREE.SkinnedMesh | undefined
  model.traverse((node) => { if (node instanceof THREE.SkinnedMesh) bound = node })
  assert.ok(high instanceof THREE.Bone && bound?.skeleton.bones.includes(high), 'the bone found by name is the bound one')
  console.log('skeleton data ok')
}

// The solid: exact volume of a closed mesh; open where solids share an edge; degenerate triangles cover nothing
{
  const soup = (...geometries: THREE.BufferGeometry[]) => gather(new THREE.Group().add(...geometries.map((geometry) => new THREE.Mesh(geometry))))
  const capsule = makeCapsule()
  const measured = solid(capsule.positions, capsule.indices)
  const exact = Math.PI * 0.3 ** 2 * 1.4 + (4 / 3) * Math.PI * 0.3 ** 3
  assert.ok(measured.closed && measured.volume !== null && Math.abs(measured.volume - exact) < 0.01 * exact, `capsule volume ${measured.volume}, exact ${exact}`)
  const box = soup(new THREE.BoxGeometry(1, 2, 3))
  const boxSolid = solid(box.positions, box.indices)
  assert.ok(boxSolid.closed && boxSolid.volume !== null && Math.abs(boxSolid.volume - 6) < 1e-6, `box volume ${boxSolid.volume}`)
  const touching = soup(new THREE.BoxGeometry(1, 1, 1), new THREE.BoxGeometry(1, 1, 1).translate(1, 1, 0))
  assert.deepEqual(solid(touching.positions, touching.indices), { closed: false, volume: null })
  const mirrored = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1))
  mirrored.scale.x = -1
  mirrored.position.x = 3
  const pair = gather(new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)), mirrored))
  assert.deepEqual(solid(pair.positions, pair.indices), { closed: true, volume: 2 }, 'a mirrored copy adds its volume')
  const degenerate = Uint32Array.from([...box.indices, box.indices[0], box.indices[0], box.indices[1]])
  assert.deepEqual(solid(box.positions, degenerate), boxSolid)
  console.log('solid ok')
}


console.log('rig.test.ts passed')
