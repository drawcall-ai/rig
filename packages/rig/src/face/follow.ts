/** The pieces a solve binds rigidly once the face rig has reshaped the model. */

import type * as THREE from 'three'
import { gather, type Soup } from '../measure/soup.js'
import { meshPieces, type MeshPiece } from '../measure/topology.js'
import type { SkeletonBone } from '../skin/skeleton.js'

/** Origin of a vertex that the face rig added. */
const ADDED = -1

/**
 * Snapshots `object` before the face rig, if `skeleton` requests pieces, and returns a function that gives `bones` the
 * pieces of the rigged model: each face bone the pieces of its meshes in `parts`, and each requested piece, which indexes
 * the model as created, the pieces it became. Measures only when called, as only a solve needs it: cached weights key
 * the pieces as requested, which with the model and the face rig determine these.
 */
export function followPieces(object: THREE.Object3D, skeleton: readonly SkeletonBone[]): (bones: readonly SkeletonBone[], parts: ReadonlyMap<string, THREE.Mesh[]>) => SkeletonBone[] {
  const before = skeleton.some((bone) => bone.pieces?.length) ? gather(object) : undefined
  const geometries = before?.meshes.map((mesh) => mesh.geometry) ?? []
  return (bones, parts) => {
    const after = gather(object)
    const pieces = meshPieces(after.positions, after.indices)
    const meshOf = (v: number) => after.meshes[after.offsets.findLastIndex((offset) => offset <= v)]
    let follow: ((index: number, bone: string) => number[]) | undefined
    return bones.map((bone) => {
      const meshes = parts.get(bone.name)
      if (meshes) return { ...bone, pieces: pieces.flatMap(({ vertices }, p) => (meshes.includes(meshOf(vertices[0])) ? [p] : [])) }
      if (!bone.pieces?.length) return bone
      if (!before) throw new Error(`face: bone "${bone.name}" has pieces its skeleton did not request`)
      const followed = follow ??= follower(before, geometries, after, pieces)
      return { ...bone, pieces: bone.pieces.flatMap((index) => followed(index, bone.name)) }
    })
  }
}

/**
 * The pieces `after` the face rig that each piece `before` it became. A piece follows through the vertices of kept
 * geometry, and through the rebuilt face mesh only when it held all of it. Fails when a piece shares the face mesh with
 * other pieces, or when the face rig joins it with another piece.
 */
function follower(before: Soup, geometries: THREE.BufferGeometry[], after: Soup, pieces: MeshPiece[]): (index: number, bone: string) => number[] {
  const original = meshPieces(before.positions, before.indices)
  const owners = new Int32Array(before.positions.length / 3)
  original.forEach(({ vertices }, piece) => { for (const v of vertices) owners[v] = piece })
  // per vertex after the face rig, the piece before it that the vertex comes from
  const origins = new Int32Array(after.positions.length / 3).fill(ADDED)
  const split = new Map<number, string>()
  before.meshes.forEach((mesh, m) => {
    const a = after.meshes.indexOf(mesh)
    if (a < 0) throw new Error(`face rig removed mesh "${mesh.name}"`)
    const from = owners.subarray(before.offsets[m], before.offsets[m] + geometries[m].getAttribute('position').count)
    if (mesh.geometry === geometries[m]) return origins.set(from, after.offsets[a])
    const held = new Set(from)
    if (held.size === 1) origins.fill(from[0], after.offsets[a], after.offsets[a] + mesh.geometry.getAttribute('position').count)
    else for (const piece of held) split.set(piece, mesh.name)
  })
  const sources = pieces.map(({ vertices }) => new Set(vertices.map((v) => origins[v]).filter((origin) => origin !== ADDED)))
  return (index, bone) => {
    if (index >= original.length) throw new Error(`bone "${bone}" names piece ${index}, but the model has ${original.length} pieces (0..${original.length - 1})`)
    const mesh = split.get(index)
    if (mesh !== undefined) throw new Error(`bone "${bone}" names piece ${index}, which shares mesh "${mesh}" with other pieces, and the face rig rebuilds that mesh's geometry; separate the piece into a mesh of its own`)
    const followed = sources.flatMap((source, p) => (source.has(index) ? [p] : []))
    for (const p of followed) {
      if (sources[p].size > 1) throw new Error(`bone "${bone}" names piece ${index}, which the face rig joins with pieces ${[...sources[p]].filter((s) => s !== index).join(', ')}`)
    }
    return followed
  }
}
