/** Linings sewn into the openings: the mouth cavity behind the slit and a socket behind each eye's rim. */

import * as THREE from 'three'
import type { Eye } from '../anatomy.js'
import type { Surface } from '../surface.js'

/** Cavity depth into the head and half height. */
const DEPTH = 0.04
const HEIGHT = 0.0164

/** Rings of the slit's rim pushed back into the head, opened vertically, closed at the back; returns the first cavity vertex. */
export function sewCavity(s: Surface, upper: number[], lower: number[], center: THREE.Vector3, material: number): number {
  const cavityStart = s.count
  const n = upper.length
  const rim = [...upper, ...lower.slice(1, -1).reverse()]
  const rings: number[][] = [rim]
  // measured from the nearer corner, so rounding never takes the sine below 0 at the far one
  const shape = (k: number) => Math.sqrt(Math.sin((Math.PI * Math.min(k, n - 1 - k)) / (n - 1)))
  for (const [depth, height] of [[0.15, 0.35], [0.35, 0.7], [0.6, 0.95], [0.85, 0.8], [1, 0.4]]) {
    rings.push(rim.map((v, r) => {
      const p = s.point(v)
      p.x -= DEPTH * depth
      p.y += (r < n ? 1 : -1) * HEIGHT * height * shape(r < n ? r : 2 * n - 2 - r)
      p.z = center.z + (p.z - center.z) * (1 - 0.25 * depth)
      return add(s, p, v)
    }))
  }
  const back = rings[rings.length - 1]
  const c = back.reduce((sum, v) => sum.add(s.point(v)), new THREE.Vector3()).divideScalar(back.length)
  c.x -= DEPTH * 0.08
  // faces point into the cavity: the back cap toward the opening in front of it
  lining(s, rings, add(s, c, back[0]), c.clone().add(new THREE.Vector3(DEPTH, 0, 0)), material)
  return cavityStart
}

/** Rim -> ring around the ball's equator -> cap behind it, facing the ball. */
export function sewSocket(s: Surface, eye: Eye, rim: number[], material: number): void {
  const c = eye.center
  const ring = rim.map((r) => {
    const p = s.point(r)
    const dy = p.y - c.y, dz = p.z - c.z
    const l = Math.hypot(dy, dz) || 1
    return add(s, new THREE.Vector3(c.x - 0.00363, c.y + (dy / l) * eye.radius * 1.02, c.z + (dz / l) * eye.radius * 1.02), r)
  })
  lining(s, [rim, ring], add(s, new THREE.Vector3(c.x - eye.radius * 1.1, c.y, c.z), rim[0]), c, material)
}

/** A vertex at `p` with its own topological id, other attributes copied from `like`. */
function add(s: Surface, p: THREE.Vector3, like: number): number {
  const v = s.interpolate(like, like, 0, s.newTopo())
  s.setPoint(v, p)
  return v
}

/** Sews each ring to the next and fans the last into `cap`, as triangles of `material` whose fan faces `inside` on the whole. */
function lining(s: Surface, rings: number[][], cap: number, inside: THREE.Vector3, material: number): void {
  const out: number[] = []
  rings.forEach((a, j) => {
    const b = rings[j + 1]
    for (let r = 0; r < a.length; r++) {
      const r2 = (r + 1) % a.length
      out.push(...(b ? [a[r], b[r], b[r2], a[r], b[r2], a[r2]] : [a[r], cap, a[r2]]))
    }
  })
  // the fan's normals sum to minus the last ring's vector area
  const last = rings[rings.length - 1], area = new THREE.Vector3()
  last.forEach((v, r) => area.add(s.point(v).cross(s.point(last[(r + 1) % last.length]))))
  if (area.dot(inside.clone().sub(s.point(cap))) >= 0) for (let t = 0; t < out.length; t += 3) [out[t + 1], out[t + 2]] = [out[t + 2], out[t + 1]]
  s.triangles.push(...out)
  for (let t = 0; t < out.length; t += 3) s.materials.push(material)
}
