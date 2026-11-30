/** Subdivides the skin around the mouth and eyes, giving the mouth cut, lips and lids the vertices they need. */

import * as THREE from 'three'
import type { Anatomy } from './anatomy.js'
import type { Surface } from './surface.js'

/** Splits triangles around the mouth until their longest edge is at most 3 mm, around the eyes 4 mm. */
export function refine(s: Surface, { mouth, eyes }: Anatomy): void {
  const { center, left, right, line } = mouth
  const box = (y0: number, y1: number, z0: number, z1: number) => new THREE.Box3(new THREE.Vector3(center.x - 0.04, y0, z0), new THREE.Vector3(center.x + 0.1, y1, z1))
  const lips = new THREE.Box3().setFromPoints([left - 0.011, center.z, right + 0.011].map((z) => new THREE.Vector3(center.x, line(z), z)))
  subdivide(s, [
    [box(lips.min.y - 0.011, lips.max.y + 0.011, lips.min.z, lips.max.z), 0.003],
    ...eyes.map((eye): [THREE.Box3, number] => [box(eye.y - 2.5 * eye.halfHeight, eye.y + 2.5 * eye.halfHeight, eye.z - 1.3 * eye.halfWidth, eye.z + 1.3 * eye.halfWidth), 0.004]),
  ])
}

/**
 * Per region in turn, halves the longest edge of every triangle reaching into it while that edge is longer than the
 * region's `max`, along with every triangle sharing that edge, across seams too, so no crack opens.
 */
export function subdivide(s: Surface, regions: [region: THREE.Box3, max: number][]): void {
  const { triangles, topo } = s
  const corner = (t: number, k: number) => triangles[t + (k % 3)]
  const edge = (t: number, k: number) => {
    const a = topo[corner(t, k)], b = topo[corner(t, k + 1)]
    return a < b ? `${a}_${b}` : `${b}_${a}`
  }
  // per edge, its triangles
  const sharing = new Map<string, Set<number>>()
  const link = (t: number, on: boolean) => {
    for (let k = 0; k < 3; k++) {
      const set = sharing.get(edge(t, k)) ?? new Set<number>()
      sharing.set(edge(t, k), set)
      if (on) set.add(t)
      else set.delete(t)
    }
  }
  for (let t = 0; t < triangles.length; t += 3) link(t, true)
  for (const [region, max] of regions) {
    const reaches = (t: number) => region.intersectsTriangle(new THREE.Triangle(...[0, 1, 2].map((k) => s.point(corner(t, k)))))
    let touching = Array.from({ length: triangles.length / 3 }, (_, i) => i * 3).filter(reaches)
    for (;;) {
      const long = new Map<string, number>()
      for (const t of touching) {
        const lengths = [0, 1, 2].map((k) => s.point(corner(t, k)).distanceTo(s.point(corner(t, k + 1))))
        const k = lengths.indexOf(Math.max(...lengths))
        if (lengths[k] > max) long.set(edge(t, k), lengths[k])
      }
      if (!long.size) break
      for (const [e] of [...long].sort((x, y) => y[1] - x[1])) {
        // one middle per vertex pair: across a seam the edge's sides have vertices of their own
        const id = s.newTopo(), middles = new Map<string, number>()
        for (const t of [...sharing.get(e) ?? []]) {
          const k = [0, 1].find((k) => edge(t, k) === e) ?? 2
          const a = corner(t, k), b = corner(t, k + 1), o = corner(t, k + 2)
          const [i, j] = a < b ? [a, b] : [b, a]
          let m = middles.get(`${i}_${j}`)
          if (m === undefined) middles.set(`${i}_${j}`, (m = s.interpolate(i, j, 0.5, id)))
          link(t, false)
          triangles.splice(t, 3, a, m, o)
          link(t, true)
          const added = triangles.push(m, b, o) - 3
          s.materials.push(s.materials[t / 3])
          link(added, true)
          if (reaches(added)) touching.push(added)
        }
      }
      touching = touching.filter(reaches)
    }
  }
}
