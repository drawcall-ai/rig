/**
 * Synthetic dressed figure as one welded, watertight surface, like a generated model: torso, a solid
 * skirt hiding the legs, and boots growing out of the hem, so hem and boots share triangles.
 * Surface nets over a signed distance field; meters, facing +z, feet at y = 0.
 */

import type { SkeletonBone } from '../src/skin/skeleton.js'

type P = readonly [number, number, number]

const capsule = (p: P, a: P, b: P, r: number): number => {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]]
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / (ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2)))
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t) - r
}

/** Skirt: a solid frustum from the waist (y 0.97, r 0.16) to the hem (y 0.15, r 0.35). */
const skirt = (p: P): number => {
  const slope = (0.35 - 0.16) / (0.97 - 0.15)
  const radius = 0.16 + (0.97 - p[1]) * slope
  const side = (Math.hypot(p[0], p[2]) - radius) / Math.hypot(1, slope)
  return Math.max(side, 0.15 - p[1], p[1] - 0.97)
}

const smoothMin = (a: number, b: number, k: number): number => {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}

function figure(p: P): number {
  let d = capsule(p, [0, 0.95, 0], [0, 1.35, 0], 0.14)
  d = smoothMin(d, capsule(p, [0, 1.5, 0], [0, 1.52, 0], 0.09), 0.04)
  d = smoothMin(d, skirt(p), 0.03)
  for (const x of [-0.12, 0.12]) {
    d = smoothMin(d, capsule(p, [x, 0.07, 0], [x, 0.24, 0], 0.065), 0.03) // boot shaft, through the hem
    d = smoothMin(d, capsule(p, [x, 0.05, 0], [x, 0.045, 0.12], 0.05), 0.02) // foot
  }
  return d
}

export interface DressMesh {
  positions: Float32Array
  indices: Uint32Array
}

/** Surface nets: one vertex per sign-changing cell at the mean of its edge crossings, a quad per crossing edge. */
export function makeDress(): DressMesh {
  const step = 0.02
  const min: P = [-0.45, -0.06, -0.45]
  const n = [Math.ceil(0.9 / step) + 1, Math.ceil(1.75 / step) + 1, Math.ceil(0.9 / step) + 1]
  const at = (i: number, j: number, k: number) => i + n[0] * (j + n[1] * k)
  const field = new Float32Array(n[0] * n[1] * n[2])
  for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
    field[at(i, j, k)] = figure([min[0] + i * step, min[1] + j * step, min[2] + k * step])
  }
  const cellVertex = new Int32Array(n[0] * n[1] * n[2]).fill(-1)
  const positions: number[] = []
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]
  const edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]]
  for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
    const values = corners.map(([x, y, z]) => field[at(i + x, j + y, k + z)])
    const sum = [0, 0, 0]
    let count = 0
    for (const [a, b] of edges) {
      if ((values[a] < 0) === (values[b] < 0)) continue
      const t = values[a] / (values[a] - values[b])
      for (let c = 0; c < 3; c++) sum[c] += corners[a][c] + (corners[b][c] - corners[a][c]) * t
      count++
    }
    if (count === 0) continue
    cellVertex[at(i, j, k)] = positions.length / 3
    positions.push(min[0] + (i + sum[0] / count) * step, min[1] + (j + sum[1] / count) * step, min[2] + (k + sum[2] / count) * step)
  }
  const indices: number[] = []
  // Each grid edge along axis a that crosses the surface joins the four cells around it
  for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) {
    const inside = field[at(i, j, k)] < 0
    for (let a = 0; a < 3; a++) {
      const next = [i, j, k]
      next[a]++
      if (next[a] >= n[a] || (field[at(next[0], next[1], next[2])] < 0) === inside) continue
      const u = (a + 1) % 3, v = (a + 2) % 3
      const cell = (du: number, dv: number) => {
        const c = [i, j, k]
        c[u] -= du
        c[v] -= dv
        return cellVertex[at(c[0], c[1], c[2])]
      }
      const q = [cell(0, 0), cell(1, 0), cell(1, 1), cell(0, 1)]
      if (inside) indices.push(q[0], q[1], q[2], q[0], q[2], q[3])
      else indices.push(q[0], q[2], q[1], q[0], q[3], q[2])
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/** Body skeleton: hips, spine, head, and both legs ending in toes. Facing +z, so the figure's left is +x. */
export const body: readonly SkeletonBone[] = [
  { name: 'Hips', position: [0, 0.95, 0] },
  { name: 'Spine', parent: 'Hips', position: [0, 1.15, 0] },
  { name: 'Head', parent: 'Spine', position: [0, 1.42, 0] },
  { name: 'Head_End', parent: 'Head', position: [0, 1.6, 0] },
  ...(['Left', 'Right'] as const).flatMap((side): SkeletonBone[] => {
    const x = side === 'Left' ? 0.12 : -0.12
    return [
      { name: `${side}UpLeg`, parent: 'Hips', position: [x * 0.85, 0.9, 0] },
      { name: `${side}Leg`, parent: `${side}UpLeg`, position: [x, 0.5, 0] },
      { name: `${side}Foot`, parent: `${side}Leg`, position: [x, 0.07, 0] },
      { name: `${side}Toe_End`, parent: `${side}Foot`, position: [x, 0.045, 0.15] },
    ]
  }),
]

/** Four skirt chains masked "skirt", hanging from the hips inside the skirt: front, back, left, right. */
export const chains: SkeletonBone[] = ([['F', [0, 1]], ['B', [0, -1]], ['L', [1, 0]], ['R', [-1, 0]]] as const).flatMap(([name, [dx, dz]]) => {
  const at = (y: number, r: number): P => [dx * r, y, dz * r]
  return [
    { name: `Skirt${name}`, parent: 'Hips', position: at(0.9, 0.1), mask: 'skirt' },
    { name: `Skirt${name}_1`, parent: `Skirt${name}`, position: at(0.55, 0.2) },
    { name: `Skirt${name}_2`, parent: `Skirt${name}_1`, position: at(0.3, 0.25) },
    { name: `Skirt${name}_End`, parent: `Skirt${name}_2`, position: at(0.17, 0.28) },
  ]
})
