/** Connectivity of triangle arrays, including vertices split by normal and UV seams. */

import { Box3, Vector3 } from 'three'
import type { Vec3 } from '../vec3.js'

export interface MeshPiece {
  /** Vertex indices into the soup's positions. */
  vertices: number[]
  min: Vec3
  max: Vec3
  /** Mean of the vertex positions. */
  center: Vec3
}

/**
 * Largest first; indices into this list name pieces in `SkeletonBone.pieces`. `copies` are vertices a mask's cut
 * added on top of the model's own; they belong to their piece without counting toward its size, so the order
 * stays that of the uncut model.
 */
export function meshPieces(positions: Float32Array, indices: Uint32Array, copies: ReadonlySet<number> = new Set()): MeshPiece[] {
  const root = connect(positions, indices)
  const grouped = new Map<number, { vertices: number[]; size: number; bounds: Box3; sum: Vector3 }>()
  const point = new Vector3()
  for (let v = 0; v < root.length; v++) {
    const piece = grouped.get(root[v]) ?? { vertices: [], size: 0, bounds: new Box3(), sum: new Vector3() }
    grouped.set(root[v], piece)
    piece.vertices.push(v)
    if (!copies.has(v)) piece.size++
    point.fromArray(positions, v * 3)
    piece.bounds.expandByPoint(point)
    piece.sum.add(point)
  }
  // Ties broken by position so the order is stable across runs
  return [...grouped.values()]
    .sort((p, q) => q.size - p.size || p.bounds.min.x - q.bounds.min.x || p.bounds.min.y - q.bounds.min.y || p.bounds.min.z - q.bounds.min.z)
    .map(({ vertices, bounds, sum }): MeshPiece => ({
      vertices,
      min: bounds.min.toArray(),
      max: bounds.max.toArray(),
      center: [sum.x / vertices.length, sum.y / vertices.length, sum.z / vertices.length],
    }))
}

/** Union-find over triangles and coincident positions: one root vertex per vertex, shared within a piece. */
function connect(positions: Float32Array, indices: Uint32Array): Int32Array {
  const count = positions.length / 3
  const parent = new Int32Array(count).map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]]
    return i
  }
  const union = (a: number, b: number): void => {
    parent[find(a)] = find(b)
  }
  weld(positions).forEach((first, v) => union(v, first))
  for (let t = 0; t < indices.length; t += 3) {
    union(indices[t], indices[t + 1])
    union(indices[t], indices[t + 2])
  }
  return parent.map((_, v) => find(v))
}

/**
 * For each vertex, the first vertex at its position: seams split vertices that one surface shares.
 * Positions match exactly, or, given a `step`, when they snap to the same point of a grid that fine
 * (two points closer than `step` can still straddle a grid line).
 */
export function weld(positions: ArrayLike<number>, step = 0): Int32Array {
  const count = positions.length / 3
  const first = new Int32Array(count)
  const byPosition = new Map<string, number>()
  const snap = (value: number) => (step > 0 ? Math.round(value / step) : value)
  for (let v = 0; v < count; v++) {
    const key = `${snap(positions[v * 3])},${snap(positions[v * 3 + 1])},${snap(positions[v * 3 + 2])}`
    const known = byPosition.get(key)
    if (known === undefined) byPosition.set(key, v)
    first[v] = known ?? v
  }
  return first
}
