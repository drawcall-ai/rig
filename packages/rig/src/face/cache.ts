/** CachedRigLoader's face rig: the edit computeFace() makes, computed once, stored, and applied to each load's model. */

import { BufferAttribute, DataTexture, Mesh, SkinnedMesh, Texture, Vector3, type Bone, type Object3D } from 'three'
import { CacheEntry } from '@drawcall/cache'
import { boneTree } from '../bone.js'
import { digest, digestModel, rounded } from '../digest.js'
import { posed } from '../measure/soup.js'
import type { SkeletonBone } from '../skin/skeleton.js'
import { applyFace, faceMesh } from './edit.js'
import { followPieces } from './follow.js'
import { checkParts, defaultParts } from './parts/index.js'
import type { FaceOptions, FaceResult } from './contract.js'

/**
 * Rigs the face of `object` and returns the bone tree to bind, the requested bones and the face bones at rest, and
 * `pieces`, which gives a solve the bones' pieces in the rigged model. The edit is keyed by what it is computed from,
 * each identified alike in every engine, so browsers apply the edit Node computed rather than rounding its math their
 * own way: `model`, the digestModel() of `object` as created; the landmarks; and the face mesh's maps and normal maps,
 * which it may read pixels from, by their sources(). Only a miss loads the rigging code. The parts and the head bone
 * are not in the key: the edit places whichever parts a load adds, under its head. Also returns `geometry`, a digest
 * of `model`, the stored edit and the parts, which identifies the rigged geometry.
 */
export async function cachedFace(object: Object3D, skeleton: readonly SkeletonBone[], options: FaceOptions, model: string, cachePath: string | undefined): Promise<{ root: Bone; pieces: (bones: readonly SkeletonBone[]) => SkeletonBone[]; face: FaceResult; geometry: string }> {
  // before the key reads them
  unskin(object)
  const follow = followPieces(object, skeleton)
  const entry = new CacheEntry({
    // Bump only when the key or the stored format changes: the cache plugin records the rigging code and its motion
    // table as inputs, so changing them recomputes the entry anyway.
    version: 'rig-face@10',
    basePath: cachePath,
    dependencies: {
      model: { value: model },
      landmarks: { value: { ...options.landmarks } },
      textures: { value: await sources(faceMesh(object, options.landmarks.noseTip)) },
    },
  })
  // the parts load beside the stored edit
  const [parts, stored] = await Promise.all([(options.parts ?? defaultParts)(), entry.load()])
  checkParts(parts)
  // copied, as the cache's bytes may sit on a shared buffer, which digests do not take
  const bytes = stored ? new Uint8Array(stored) : await rigFace(object, options, entry)
  const geometry = await digest(new TextEncoder().encode(model + await digest(bytes) + await digestModel(parts)))
  const { bones, owned, ...face } = await applyFace(object, bytes, parts)
  const root = boneTree([...skeleton, ...bones.map((bone) => ({ ...bone, parent: options.head }))])
  // boneTree() leaves every bone unturned, so a face bone's rest rotation is also its local one
  for (const { name, rotation } of bones) {
    const bone = root.getObjectByName(name)
    if (!bone) throw new Error(`face: boneTree() left out the face bone ${name}`)
    bone.quaternion.fromArray(rotation)
  }
  return { root, pieces: (bones) => follow(bones, owned), face, geometry }
}

/**
 * What identifies each map and normal map of the face mesh's materials, which the face rig may read: its image, by the
 * source a ModelLoader texture carries (see requireTextures()) or the digest of a DataTexture's pixels, and how the
 * face rig samples it, by its uv channel and what Texture.transformUv() reads, the matrix updated first as a renderer
 * would. Other images, such as one a browser decoded its own way, and flipped ones fail.
 */
function sources(mesh: Mesh) {
  const textures = [mesh.material].flat().flatMap((material) => ['map' in material && material.map, 'normalMap' in material && material.normalMap].flatMap((texture) => (texture instanceof Texture ? [{ texture, material }] : [])))
  return Promise.all(textures.map(async ({ texture, material }) => {
    if (texture.flipY) throw new Error(`face: texture "${texture.name}" of material "${material.name}" on mesh "${mesh.name}" is flipped (flipY), as glTF textures never are; the face rig reads unflipped ones`)
    if (texture.matrixAutoUpdate) texture.updateMatrix()
    const { channel, mapping, wrapS, wrapT, matrix } = texture
    const sampling = { channel, mapping, wrapS, wrapT, matrix: rounded(matrix.elements) }
    const source: unknown = texture.userData.source
    if (typeof source === 'string') return { source, ...sampling }
    const data = texture instanceof DataTexture ? texture.image.data : undefined
    if (ArrayBuffer.isView(data)) return { source: await digest(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()), ...sampling }
    throw new Error(`face: cannot identify texture "${texture.name}" of material "${material.name}" on mesh "${mesh.name}" for the face rig's cache; load the model with ModelLoader, or give it a DataTexture`)
  }))
}

/** Computes the edit and saves it. */
async function rigFace(object: Object3D, options: FaceOptions, entry: CacheEntry): Promise<Uint8Array<ArrayBuffer>> {
  const [{ computeFace }, { MOTIONS }] = await Promise.all([import('./rig/index.js'), import('./rig/motions.js')])
  const bytes = await computeFace(object, options.landmarks)
  await entry.save(bytes, { dependencies: [{ path: MOTIONS.href }] })
  return bytes
}

/**
 * Replaces each skinned mesh under `object` with a static mesh in its current pose, at its place in the tree so piece
 * indices keep their meaning: the face rig reshapes only unskinned meshes, and bind() drops the old armature either way.
 */
function unskin(object: Object3D): void {
  object.updateWorldMatrix(true, true)
  const skinned: SkinnedMesh[] = []
  object.traverse((node) => node instanceof SkinnedMesh && skinned.push(node))
  for (const mesh of skinned) {
    const parent = mesh.parent
    // CachedRigLoader refuses a bare mesh, so every mesh under the object has a parent
    if (!parent) throw new Error(`face: skinned mesh "${mesh.name}" has no parent`)
    const geometry = mesh.geometry.clone()
    geometry.deleteAttribute('skinIndex')
    geometry.deleteAttribute('skinWeight')
    const count = geometry.getAttribute('position').count
    const positions = new Float32Array(count * 3)
    const v = new Vector3()
    for (let i = 0; i < count; i++) posed(mesh, i, v).toArray(positions, i * 3)
    geometry.setAttribute('position', new BufferAttribute(positions, 3))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    const still = new Mesh().copy(mesh, false)
    still.geometry = geometry
    for (const child of [...mesh.children]) still.add(child)
    parent.children[parent.children.indexOf(mesh)] = still
    still.parent = parent
    mesh.parent = null
  }
}
