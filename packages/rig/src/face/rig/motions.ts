/**
 * The motion table: control points on a reference face (ICT-FaceKit's generic neutral face, MIT) and how each ARKit
 * shape moves them. Its file holds them in reference space, where every face rigging step runs: the reference face's
 * frame, in meters, facing +x with y up and the head's left at -z, so distances there are those of a human head.
 * `browOuterUp*` moves only what `browInnerUp` leaves of the brow's raise (none of the inner brow, most of the outer), so
 * the two together raise the brow once, about 12 mm, as ARKit's outer and inner brow raisers do.
 */

import * as THREE from 'three'
import { ModelLoader } from '#model'
import { matches } from '../matches.js'
import { FITTED } from '../landmarks.js'

export interface Motions {
  /**
   * Where each point sits on the reference face: the control points on its skin, every fitted landmark under its own name
   * and points around them, and the `jaw` points. `mouthCenter` lies where the lips meet, so the lip edge points `upper`
   * and `lower` carry its motion.
   */
  points: Record<string, THREE.Vector3>
  /** Control points on the edge of the upper and of the lower lip, where the lips meet: pairs at one place, in order. */
  upper: string[]
  lower: string[]
  /** Points on the lower teeth, not the skin: their motion under a jaw shape fits the jaw's rigid motion. */
  jaw: string[]
  /** ARKit name -> control point -> its motion; a point a shape leaves still is left out. */
  shapes: Record<string, Partial<Record<string, THREE.Vector3>>>
}

/** The motion table's file, which computeFace() reads; a glTF holding the table, in millimeters, as its scene's extras. */
export const MOTIONS = new URL('../../../assets/motions.gltf', import.meta.url)

let loading: Promise<Motions> | undefined

export function motions(): Promise<Motions> {
  loading ??= load()
  return loading
}

async function load(): Promise<Motions> {
  const table: unknown = (await new ModelLoader().loadAsync(MOTIONS.href)).scene.userData
  const point = [0, 0, 0]
  if (!matches<{ points: Record<string, number[]>; upper: string[]; lower: string[]; jaw: string[]; shapes: Record<string, Record<string, number[]>> }>(table, { points: { '*': point }, upper: [''], lower: [''], jaw: [''], shapes: { '*': { '*': point } } })) {
    throw new Error('face: the motion table is malformed')
  }
  const meters = (p: number[]) => new THREE.Vector3().fromArray(p).divideScalar(1000)
  const map = <T, U>(record: Record<string, T>, f: (value: T) => U) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, f(v)]))
  if (table.upper.length !== table.lower.length) throw new Error(`face: the motion table pairs ${table.upper.length} upper lip points with ${table.lower.length} lower ones`)
  const named = [...FITTED, ...table.upper, ...table.lower, ...table.jaw, ...Object.values(table.shapes).flatMap((moves) => Object.keys(moves))]
  const missing = [...new Set(named)].filter((name) => !table.points[name])
  if (missing.length) throw new Error(`face: the motion table lacks the points ${missing.join(', ')}`)
  return { ...table, points: map(table.points, meters), shapes: map(table.shapes, (moves) => map(moves, meters)) }
}
