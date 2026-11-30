/** Opens each eye: removes the skin over the eyeball, seats the lid rim on the ball and sews a socket behind it. */

import type { Eye } from '../anatomy.js'
import type { Surface } from '../surface.js'
import { sewSocket } from './sew.js'

/** Cuts the opening and returns its rim vertices, in loop order. Only skin is cut: triangles of `socketMaterial` (the mouth cavity) stay. */
export function cutEye(s: Surface, eye: Eye, socketMaterial: number): number[] {
  const c = eye.center
  const inside = (t: number) => {
    const p = s.point(s.triangles[t]).add(s.point(s.triangles[t + 1])).add(s.point(s.triangles[t + 2])).divideScalar(3)
    return p.x > c.x && ((p.y - eye.y) / eye.halfHeight) ** 2 + ((p.z - eye.z) / eye.halfWidth) ** 2 < 1
  }
  const T = s.topo
  const skin = (t: number) => s.materials[t / 3] !== socketMaterial
  const edge = (t: number, a: number, b: number) => `${T[s.triangles[t + (a % 3)]]}_${T[s.triangles[t + (b % 3)]]}`
  const cut = new Set<number>()
  for (let t = 0; t < s.triangles.length; t += 3) if (skin(t) && inside(t)) cut.add(t)
  if (!cut.size) throw new Error(`face: no skin inside the eye opening at reference z=${eye.z.toFixed(4)}; check the eye landmarks`)
  // a skin triangle with two edges on the opening is a tooth of the cut's zigzag, which would fold once the rim is
  // seated on the intended opening: cut it too
  for (let grown = true; grown;) {
    grown = false
    const open = new Set<string>()
    for (const t of cut) for (let k = 0; k < 3; k++) open.add(edge(t, k + 1, k))
    for (let t = 0; t < s.triangles.length; t += 3) {
      if (cut.has(t) || !skin(t)) continue
      if ([0, 1, 2].filter((k) => open.has(edge(t, k, k + 1))).length >= 2) { cut.add(t); grown = true }
    }
  }
  const kept: number[] = [], materials: number[] = [], keptEdges = new Set<string>()
  for (let t = 0; t < s.triangles.length; t += 3) {
    if (cut.has(t)) continue
    kept.push(...s.triangles.slice(t, t + 3))
    materials.push(s.materials[t / 3])
    for (let k = 0; k < 3; k++) keptEdges.add(edge(t, k, k + 1))
  }
  // rim: edges of cut faces whose reverse survives in kept faces, followed in topological space
  const next = new Map<number, number>(), vertexOf = new Map<number, number>()
  for (let t = 0; t < s.triangles.length; t += 3) for (let k = 0; cut.has(t) && k < 3; k++) {
    const a = s.triangles[t + k], b = s.triangles[t + (k + 1) % 3]
    if (!keptEdges.has(edge(t, k + 1, k))) continue
    next.set(T[a], T[b])
    vertexOf.set(T[a], a)
    vertexOf.set(T[b], b)
  }
  const start = next.keys().next().value
  if (start === undefined) throw new Error('face: the eye opening has no rim')
  const loop = [start]
  for (let v = next.get(start); v !== undefined && v !== start && loop.length <= next.size; v = next.get(v)) loop.push(v)
  if (loop.length !== next.size) throw new Error(`face: the eye opening at reference z=${eye.z.toFixed(4)} has ${next.size} rim vertices but a loop of ${loop.length}; the skin there must be closed (eyes painted on, not modeled as holes)`)
  seat(s, eye, new Set(loop))
  const rim = loop.map((t) => vertexOf.get(t) ?? t)
  s.triangles = kept
  s.materials = materials
  sewSocket(s, eye, rim, socketMaterial)
  return rim
}

/** Moves the rim onto the ball and pushes skin inside the ball out to just above it. */
function seat(s: Surface, eye: Eye, rimTopo: Set<number>): void {
  const c = eye.center
  const rimRadius = eye.radius + 0.00036, skinRadius = eye.radius + 0.00127
  for (let v = 0; v < s.count; v++) {
    const p = s.point(v)
    if (rimTopo.has(s.topo[v])) {
      // whole triangles were cut, leaving a zigzag: move rim points onto the intended opening, then onto the ball
      const dy = p.y - eye.y, dz = p.z - eye.z
      const q = Math.hypot(dy / eye.halfHeight, dz / eye.halfWidth)
      p.y = eye.y + dy / q
      p.z = eye.z + dz / q
      s.setPoint(v, p.sub(c).setLength(rimRadius).add(c))
    } else if (p.distanceTo(c) < skinRadius && p.x > c.x - eye.radius * 0.5) s.setPoint(v, p.sub(c).setLength(skinRadius).add(c))
  }
}
