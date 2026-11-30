/**
 * The motion table's shapes carried onto the face: a spline through the landmarks places each control point on the face,
 * and per shape a spline through the control points interpolates their motions over the skin. That spline runs in four
 * dimensions, the fourth lifting the lips apart (see `lifted`), so the upper and lower lip move on their own across the
 * mouth's cut while the skin beyond the corners stays one surface.
 */

import * as THREE from 'three'
import { rigid } from '../fit.js'
import { harmonic } from '../graph.js'
import { FITTED } from '../../landmarks.js'
import type { Motions } from '../motions.js'
import { Spline } from './spline.js'
import type { Tissue } from './tissue.js'

/** How far apart the lifted lips lie at the mouth's middle, per side, and how far above and below the lip line the lift eases out. */
const LIFT = 0.01
const LIFT_HEIGHT = 0.015

export function interpolate(m: Motions, tissue: Tissue): { deltas: Record<string, Float32Array>; jaw: [string, THREE.Matrix4][] } {
  const { rest, topo, mouth, anatomy } = tissue
  const warp = new Spline(FITTED.map((name) => m.points[name].toArray()), FITTED.map((name) => anatomy.point(name).toArray()))
  const placed: Record<string, THREE.Vector3> = Object.fromEntries(Object.entries(m.points).map(([name, p]) => [name, new THREE.Vector3().fromArray(warp.at(p.toArray()))]))
  const controls = Object.keys(m.points).filter((name) => name !== 'mouthCenter' && !m.jaw.includes(name))
  const names = Object.keys(m.shapes)
  const lipOf = (name: string) => (m.upper.includes(name) ? 1 : m.lower.includes(name) ? -1 : undefined)
  const spline = new Spline(
    controls.map((name) => lifted(placed[name], tissue, lipOf(name))),
    controls.map((name) => names.flatMap((shape) => motion(m, shape, name).toArray())),
  )
  const count = rest.length / 3
  const deltas = Object.fromEntries(names.map((name) => [name, new Float32Array(count * 3)]))
  // per topological id on the cut, its lip, so a copy across a seam takes its own lip too
  const lips = new Map([...mouth.upper.map((v): [number, number] => [topo[v], 1]), ...mouth.lower.map((v): [number, number] => [topo[v], -1])])
  const cut = new Map<number, number[]>()
  const p = new THREE.Vector3(), out = new Float64Array(names.length * 3)
  for (let v = 0; v < mouth.cavityStart; v++) {
    const lip = lips.get(topo[v])
    if (lip) cut.set(topo[v], [...cut.get(topo[v]) ?? [], v])
    p.fromArray(rest, v * 3)
    const mobility = tissue.mobility(p)
    if (!mobility) continue
    spline.at(lifted(p, tissue, lip), out)
    names.forEach((name, s) => { for (let k = 0; k < 3; k++) deltas[name][v * 3 + k] = out[s * 3 + k] * mobility })
  }
  const jaw: [string, THREE.Matrix4][] = []
  for (const name of names) {
    // a shape keeping the lips together, as its upper and lower lip edge move alike, keeps the cut closed between the
    // control points too: each pair of copies across it moves by their average
    if (m.upper.every((control, i) => motion(m, name, control).equals(motion(m, name, m.lower[i])))) {
      mouth.upper.forEach((u, i) => {
        const l = mouth.lower[i], mean = new THREE.Vector3().fromArray(deltas[name], u * 3).add(new THREE.Vector3().fromArray(deltas[name], l * 3)).multiplyScalar(0.5)
        for (const v of [...cut.get(topo[u]) ?? [], ...cut.get(topo[l]) ?? []]) mean.toArray(deltas[name], v * 3)
      })
    }
    // only the jaw shapes move the jaw, the lips move on their own
    const moved = name.startsWith('jaw') ? jawMotion(m, name, placed) : new THREE.Matrix4()
    fillCavity(deltas[name], tissue, moved)
    if (name.startsWith('jaw')) jaw.push([name, moved])
  }
  return { deltas, jaw }
}

/**
 * `p` with a fourth coordinate lifting the lips apart: up for the upper lip, down for the lower, by LIFT at the mouth's
 * middle and less toward its corners, where they meet, easing out over LIFT_HEIGHT above and below the lip line. Points on
 * the cut give their `lip` (1 upper, -1 lower), as they lie on the lip line itself.
 */
function lifted(p: THREE.Vector3, { anatomy }: Tissue, lip?: number): number[] {
  const { center, left, right, line } = anatomy.mouth
  const u = (p.z - center.z) / (p.z < center.z ? center.z - left : right - center.z)
  const dy = p.y - line(p.z)
  const side = lip ?? (dy < 0 ? -1 : 1)
  return [p.x, p.y, p.z, side * LIFT * Math.sqrt(Math.max(0, 1 - u * u)) * Math.max(0, 1 - (dy / LIFT_HEIGHT) ** 2) ** 2]
}

/** The jaw's rigid motion under jaw shape `name`, as its points on the lower teeth move. */
function jawMotion(m: Motions, name: string, placed: Record<string, THREE.Vector3>): THREE.Matrix4 {
  return rigid(m.jaw.map((control) => placed[control]), m.jaw.map((control) => placed[control].clone().add(motion(m, name, control))))
}

/** How shape `name` moves control point `control`. */
const motion = (m: Motions, name: string, control: string) => m.shapes[name][control] ?? new THREE.Vector3()

/** The mouth cavity: harmonic from the slit to the jaw's rigid motion `jaw` deep inside (still skull above). */
function fillCavity(delta: Float32Array, tissue: Tissue, jaw: THREE.Matrix4): void {
  const { rest, graph, mouth, anatomy } = tissue
  const count = rest.length / 3
  const active = new Uint8Array(graph.adj.length)
  for (let v = mouth.cavityStart; v < count; v++) active[graph.node[v]] = 1
  for (const v of [...mouth.upper, ...mouth.lower]) active[graph.node[v]] = 1
  const fixed = [0, 1, 2].map(() => new Map<number, number>())
  for (const v of [...mouth.upper, ...mouth.lower]) for (let k = 0; k < 3; k++) fixed[k].set(graph.node[v], delta[v * 3 + k])
  const q = new THREE.Vector3()
  const deep = anatomy.mouth.center.x - 0.0286
  for (let v = mouth.cavityStart; v < count; v++) {
    q.fromArray(rest, v * 3)
    if (q.x > deep) continue
    const moved = q.clone().applyMatrix4(jaw).sub(q).multiplyScalar(tissue.jaw[v])
    for (let k = 0; k < 3; k++) fixed[k].set(graph.node[v], moved.getComponent(k))
  }
  const solved = fixed.map((f) => harmonic(graph.adj, f, active, 1500))
  for (let v = mouth.cavityStart; v < count; v++) for (let k = 0; k < 3; k++) delta[v * 3 + k] = solved[k][graph.node[v]]
}
