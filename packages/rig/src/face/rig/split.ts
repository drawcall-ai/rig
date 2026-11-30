/** Splitting the rigged face geometry into the parts the face rig stores, by what its morph targets move. */

import type * as THREE from 'three'
import { subset } from '../edit.js'

/**
 * `rigged`, the face `mesh`'s geometry refined, cut and baked, as the parts the face rig stores: the triangles of
 * material `cavity` as the interior, and the rest as the moving part, except the mesh's triangles that come through
 * unmoved, which stay in it; `removed` lists the others as runs.
 */
export function split(mesh: THREE.Mesh, rigged: THREE.BufferGeometry, cavity: number): { moving: THREE.BufferGeometry; interior: THREE.BufferGeometry; removed: number[] } {
  const moved = new Uint8Array(rigged.getAttribute('position').count)
  const { position = [], normal = [] } = rigged.morphAttributes
  for (const target of [...position, ...normal]) {
    for (let v = 0; v < moved.length; v++) if (target.getX(v) || target.getY(v) || target.getZ(v)) moved[v] = 1
  }
  const after = new Set(triangles(rigged).map(String))
  const before = triangles(mesh.geometry)
  const kept = new Set(before.filter((triangle) => !triangle.some((v) => moved[v]) && after.has(String(triangle))).map(String))
  const parts = [subset(rigged, (_, m, triangle) => m !== cavity && !kept.has(String(triangle))), subset(rigged, (_, m) => m === cavity)]
  // a degenerate cut would otherwise surface far away, as NaN in the skin weights
  if (!parts.every((g) => [g.getAttribute('position'), ...Object.values(g.morphAttributes).flat()].every((x) => x.array.every(Number.isFinite)))) throw new Error('face: the rig came out non-finite; check the mouth and eye landmarks')
  const [moving, interior] = parts
  // a single material draws the whole geometry, which groups would split
  if (!Array.isArray(mesh.material)) moving.clearGroups()
  interior.clearGroups()
  return {
    moving,
    interior,
    removed: runs(before.flatMap((triangle, t) => (kept.has(String(triangle)) ? [] : [t]))),
  }
}

/** The corners of each triangle of `g`, in index order. */
function triangles(g: THREE.BufferGeometry): number[][] {
  const index = g.getIndex()
  const count = (index ? index.count : g.getAttribute('position').count) / 3
  return Array.from({ length: count }, (_, t) => [0, 1, 2].map((k) => (index ? index.getX(3 * t + k) : 3 * t + k)))
}

/** Ascending `values` as runs of consecutive ones: first, count, first, count... */
function runs(values: number[]): number[] {
  const out: number[] = []
  for (const value of values) {
    const n = out.length
    if (n && out[n - 2] + out[n - 1] === value) out[n - 1]++
    else out.push(value, 1)
  }
  return out
}
