/** The lids close by turning about the eyeball's lateral axis: per vertex, how far each lid's skin turns. */

import * as THREE from 'three'
import { vertexField } from '../graph.js'
import type { Tissue } from './tissue.js'

/** The eyeball's lateral axis in reference space, about which the lids turn. */
export const LATERAL = new THREE.Vector3(0, 0, 1)

/**
 * Per eye, the upper and lower lid's closing angle per vertex (radians): exact on the rim, where the lids meet on a smooth
 * line from corner to corner a quarter of the way up the opening, 0 on the surrounding face, harmonic between.
 */
function lidAngles(tissue: Tissue): { upper: Float32Array; lower: Float32Array }[] {
  const { rest, graph, anatomy, rims } = tissue
  return anatomy.eyes.map((eye, e) => {
    const c = eye.center
    const q = new THREE.Vector3()
    const active = new Uint8Array(graph.adj.length)
    const far = new Set<number>()
    for (let v = 0; v < rest.length / 3; v++) {
      q.fromArray(rest, v * 3)
      const d = q.distanceTo(c)
      if (d > 0.02907) continue
      active[graph.node[v]] = 1
      if (d > 0.02089 || q.x < c.x - 0.00363 || q.y > c.y + 0.01181 || q.y < c.y - 0.0109) far.add(graph.node[v])
    }
    const p = (v: number) => new THREE.Vector3().fromArray(rest, v * 3)
    const elevation = (v: number) => Math.atan2(p(v).y - c.y, p(v).x - c.x)
    const isUpper = (v: number) => p(v).y > c.y + 0.00073 || (Math.abs(p(v).z - c.z) < eye.halfWidth * 0.5 && p(v).y > c.y)
    const rim = rims[e]
    const uppers = rim.filter(isUpper), lowers = rim.filter((v) => !isUpper(v))
    if (!uppers.length || !lowers.length) throw new Error('face: an eye opening has no upper or no lower lid; check the lid landmarks')
    // the closed lids' line at the rim vertex's depth, so the lids close smoothly
    const meet = (v: number) => {
      const dz = (p(v).z - eye.z) / eye.halfWidth
      return Math.atan2(-0.5 * eye.halfHeight * Math.max(0, 1 - dz ** 2), p(v).x - c.x)
    }
    const solve = (upper: boolean) => {
      const fixed = new Map<number, number>()
      for (const n of far) fixed.set(n, 0)
      for (const v of uppers) fixed.set(graph.node[v], upper ? Math.max(0, elevation(v) - meet(v) + 0.05) : 0)
      for (const v of lowers) fixed.set(graph.node[v], upper ? 0 : Math.max(0, meet(v) - elevation(v)))
      return vertexField(graph, fixed, active, 3000)
    }
    return { upper: solve(true), lower: solve(false) }
  })
}

/**
 * eyeBlink (lids closed) and eyeWide (upper lid raised) per side, as reference-space deltas, with each vertex's turn about
 * its eyeball's lateral axis (radians), which its normal follows.
 */
export function lidShapes(tissue: Tissue): { shapes: Record<string, Float32Array>; turns: Record<string, Float32Array> } {
  const angles = lidAngles(tissue)
  const shapes: Record<string, Float32Array> = {}, turns: Record<string, Float32Array> = {}
  const add = (name: string, e: number, blink: number) => {
    const { center } = tissue.anatomy.eyes[e]
    const { upper, lower } = angles[e]
    const delta = new Float32Array(tissue.rest.length)
    const turn = upper.map((u, i) => -blink * u + Math.max(0, blink) * lower[i])
    const v = new THREE.Vector3(), p = new THREE.Vector3()
    for (let i = 0; i < turn.length; i++) {
      if (turn[i]) v.fromArray(tissue.rest, i * 3).sub(center).applyAxisAngle(LATERAL, turn[i]).add(center).sub(p.fromArray(tissue.rest, i * 3)).toArray(delta, i * 3)
    }
    shapes[name] = delta
    turns[name] = turn
  }
  for (const [shape, blink] of [['eyeBlink', 1], ['eyeWide', -0.3]] as const) {
    for (const [e, side] of ['Left', 'Right'].entries()) add(`${shape}${side}`, e, blink)
  }
  return { shapes, turns }
}
