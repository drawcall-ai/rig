/** Opens the mouth: slits the skin along the lip line and sews a cavity into the slit. */

import type { Anatomy } from '../anatomy.js'
import type { Openings, Surface } from '../surface.js'
import { sewCavity } from './sew.js'

/** Only triangles this close to the lip line are split. */
const BAND = 0.0073
/** Only skin this far behind the lips is cut: the face, not the hair or the back of the head. */
const REACH = 0.0286

export function cutMouth(s: Surface, { mouth }: Anatomy, cavityMaterial: number): Openings['mouth'] {
  const { center, left, right, line } = mouth
  const f = (v: number) => {
    const d = s.positions[v * 3 + 1] - line(s.positions[v * 3 + 2])
    return Math.abs(d) < 1e-9 ? 1e-9 : d
  }
  const inBand = (v: number) => {
    const x = s.positions[v * 3], z = s.positions[v * 3 + 2]
    return x > center.x - REACH && z > left - BAND && z < right + BAND && Math.abs(f(v)) < BAND
  }
  // vertices by unwelded edge and side; by welded edge, where the lip line crosses it and its first vertex above and
  // below, one and the same where the slit stays closed
  const vertices = new Map<string, number>()
  const crossings = new Map<string, { z: number; open: boolean; above?: number; below?: number }>()
  const cross = (a: number, b: number, side: number): number => {
    const [i, j] = a < b ? [a, b] : [b, a]
    const t = f(i) / (f(i) - f(j))
    const z = s.point(i).lerp(s.point(j), t).z
    // between the corners the slit opens (a vertex per side); beyond them it stays one surface
    const open = z > left && z < right
    const key = `${i}_${j}_${open ? side : 0}`
    let v = vertices.get(key)
    if (v !== undefined) return v
    const edge = s.topo[i] < s.topo[j] ? `${s.topo[i]}_${s.topo[j]}` : `${s.topo[j]}_${s.topo[i]}`
    const crossing = crossings.get(edge) ?? { z, open }
    crossings.set(edge, crossing)
    // copies across a seam share their side's topological id
    const twin = open ? (side > 0 ? crossing.above : crossing.below) : (crossing.above ?? crossing.below)
    v = s.interpolate(i, j, t, twin === undefined ? s.newTopo() : s.topo[twin])
    vertices.set(key, v)
    if (side > 0) crossing.above ??= v
    else crossing.below ??= v
    return v
  }
  const triangles: number[] = [], materials: number[] = []
  for (let t = 0; t < s.triangles.length; t += 3) {
    const tri = [s.triangles[t], s.triangles[t + 1], s.triangles[t + 2]]
    const sign = tri.map((v) => Math.sign(f(v)))
    if (!tri.every(inBand) || (sign[0] === sign[1] && sign[1] === sign[2])) {
      triangles.push(...tri)
      materials.push(s.materials[t / 3])
      continue
    }
    // rotate so the lone vertex comes first, keeping winding
    const lone = sign[0] === sign[1] ? 2 : sign[0] === sign[2] ? 1 : 0
    const [l, a, b] = [tri[lone], tri[(lone + 1) % 3], tri[(lone + 2) % 3]]
    const own = sign[lone] > 0 ? 1 : -1
    const la = cross(l, a, own), bl = cross(b, l, own), oa = cross(l, a, -own), ob = cross(b, l, -own)
    triangles.push(l, la, bl, oa, a, b, oa, b, ob)
    materials.push(s.materials[t / 3], s.materials[t / 3], s.materials[t / 3])
  }
  s.triangles = triangles
  s.materials = materials
  // the slit chain by z: the open stretch plus one shared vertex at each end
  const chain = [...crossings.values()].sort((a, b) => a.z - b.z)
  const first = chain.findIndex((c) => c.open), last = chain.findLastIndex((c) => c.open)
  const before = chain[first - 1], after = chain[last + 1]
  if (first < 0 || !before || !after) throw new Error('face: the lip line does not cross the skin between the mouth corners; check mouthCornerLeft/Right and mouthCenter lie where the lips meet')
  const slit = chain.slice(first, last + 1)
  const [end0, end1] = [before, after].flatMap((c) => c.above ?? c.below ?? [])
  const upper = [end0, ...slit.flatMap((c) => c.above ?? []), end1]
  const lower = [end0, ...slit.flatMap((c) => c.below ?? []), end1]
  const unpaired = 2 * (slit.length + 2) - upper.length - lower.length
  if (unpaired) throw new Error(`face: the lip line crosses an open edge of the skin at ${unpaired} points between the corners: the lips must be one closed surface, not a modeled opening; or the mouth landmarks are off the lip line`)
  return { upper, lower, cavityStart: sewCavity(s, upper, lower, center, cavityMaterial) }
}
