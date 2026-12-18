/**
 * Masks: per-vertex values from 0 to 1, painted with brush strokes in model coordinates, that hand vertices from
 * the body's bones to a masked chain's bones (see SkeletonBone.mask). Soft edges blend the two skinnings;
 * hard edges, where one edge of the mesh runs from 0 to 1, cut the mesh so each side moves on its own.
 */

import { segmentDistanceSq, type Vec3 } from '../vec3.js'
import type { SkeletonBone } from './skeleton.js'

/** Where a stroke paints, in model coordinates: an axis-aligned box or a capsule around a segment (a sphere when its ends meet). */
export type Shape =
  | { readonly box: readonly [Vec3, Vec3] }
  | { readonly capsule: readonly [Vec3, Vec3]; readonly radius: number }

/**
 * One brush stroke. Strokes apply in order, each mixing the mask toward `value` (default 1; 0 erases).
 * `falloff` is the width of a soft edge around the shape on every side (default 0: a hard edge). The mesh is cut along
 * the triangles where an edge runs from 0 to 1, so a hard edge follows them and a soft edge narrower than them cuts too.
 */
export type Stroke = Shape & { readonly value?: number; readonly falloff?: number }

/** Strokes per mask name; each name is the `mask` of a chain in the skeleton. */
export type Masks = Readonly<Record<string, readonly Stroke[]>>

/** A mask's value per vertex of the soup. */
export interface Painted {
  name: string
  values: Float32Array<ArrayBuffer>
}

/** What the solve needs of the masks: their strokes, their values, and the vertices their cut copied. */
export interface MaskData {
  masks: Masks
  painted: Painted[]
  copies: Uint32Array<ArrayBuffer>
}

/** Checks that masks and the skeleton's masked chains name each other, and that every stroke is well formed. */
export function checkMasks(masks: Masks, skeleton: readonly SkeletonBone[]): void {
  const chained = new Set(skeleton.flatMap((bone) => (bone.mask === undefined ? [] : [bone.mask])))
  for (const name of chained) if (!Object.hasOwn(masks, name)) throw new Error(`bones use mask "${name}", but no strokes paint it; paint it in CachedRigLoader's mask option`)
  for (const [name, strokes] of Object.entries(masks)) {
    if (!chained.has(name)) throw new Error(`mask "${name}" moves no bones; give a chain's first bone mask: "${name}"`)
    for (const [s, stroke] of strokes.entries()) {
      const where = `mask "${name}" stroke ${s}`
      if ('box' in stroke === 'capsule' in stroke) throw new Error(`${where}: give exactly one of box or capsule`)
      const points = 'box' in stroke ? stroke.box : stroke.capsule
      if (!points.flat().every(Number.isFinite)) throw new Error(`${where}: coordinates must be finite numbers, got ${JSON.stringify(points)}`)
      if ('box' in stroke && stroke.box[0].some((value, a) => value > stroke.box[1][a])) throw new Error(`${where}: box is [min, max], but min exceeds max`)
      if ('capsule' in stroke && !(stroke.radius >= 0)) throw new Error(`${where}: radius must be 0 or more, got ${stroke.radius}`)
      const { value = 1, falloff = 0 } = stroke
      if (!(value >= 0 && value <= 1)) throw new Error(`${where}: value must be within 0..1, got ${value}`)
      if (!(falloff >= 0)) throw new Error(`${where}: falloff must be 0 or more, got ${falloff}`)
    }
  }
}

/** Paints each mask, checked by checkMasks, over world-space vertices. */
export function paint(masks: Masks, positions: Float32Array): Painted[] {
  return Object.entries(masks).map(([name, strokes]) => {
    const values = new Float32Array(positions.length / 3)
    for (const stroke of strokes) {
      const distance = outside(stroke)
      const { value = 1, falloff = 0 } = stroke
      for (let v = 0; v < values.length; v++) {
        const d = distance(positions, v * 3)
        if (d <= 0) values[v] = value
        else if (d < falloff) values[v] += (value - values[v]) * (1 - d / falloff)
      }
    }
    return { name, values }
  })
}

/** Distance from a vertex to the stroke's shape, 0 inside it. */
function outside(stroke: Stroke): (positions: Float32Array, offset: number) => number {
  if ('box' in stroke) {
    const [min, max] = stroke.box
    return (positions, offset) => {
      let sum = 0
      for (let a = 0; a < 3; a++) {
        const p = positions[offset + a]
        const d = Math.max(min[a] - p, 0, p - max[a])
        sum += d * d
      }
      return Math.sqrt(sum)
    }
  }
  const { capsule: [start, end], radius } = stroke
  return (positions, offset) => Math.max(0, Math.sqrt(segmentDistanceSq(positions, offset, start, end)) - radius)
}

export interface CutSoup extends Omit<MaskData, 'masks'> {
  positions: Float32Array<ArrayBuffer>
  indices: Uint32Array<ArrayBuffer>
  /** First vertex of each mesh, as in Soup. */
  offsets: number[]
  /** Per mesh, the original local vertex each of its vertices copies. */
  sources: Int32Array[]
}

/**
 * Cuts along hard mask edges: each triangle with corners at 0 and at 1 goes to the side most of it is on,
 * and its corners on the other side become copies owned by that side, shared with its neighbors there.
 * Nothing is removed, so the rest pose looks the same. Each mesh keeps its vertices first, then its copies.
 */
export function cut(positions: Float32Array<ArrayBuffer>, indices: Uint32Array<ArrayBuffer>, offsets: readonly number[], painted: readonly Painted[]): CutSoup {
  const total = positions.length / 3
  const uncut = (): CutSoup => {
    const sources = offsets.map((offset, m) => Int32Array.from({ length: (offsets[m + 1] ?? total) - offset }, (_, v) => v))
    return { positions, indices, offsets: [...offsets], sources, painted: [...painted], copies: new Uint32Array() }
  }
  if (painted.length === 0) return uncut()
  const meshOf: number[] = []
  offsets.forEach((offset, m) => { for (let v = offset; v < (offsets[m + 1] ?? total); v++) meshOf.push(m) })
  const source = Array.from({ length: total }, (_, v) => v)
  const values = painted.map((mask) => Array.from(mask.values))
  const corners = Array.from(indices)
  const copies = new Map<string, number>()
  for (const [k, mask] of values.entries()) {
    for (let t = 0; t < corners.length; t += 3) {
      const triangle = [corners[t], corners[t + 1], corners[t + 2]]
      const own = triangle.map((v) => mask[v])
      if (!own.includes(0) || !own.includes(1)) continue
      const side = own[0] + own[1] + own[2] >= 1.5 ? 1 : 0
      for (let c = 0; c < 3; c++) {
        if (Math.abs(own[c] - side) !== 1) continue
        const v = triangle[c]
        const key = `${v}:${k}`
        let copy = copies.get(key)
        if (copy === undefined) {
          copy = source.length
          copies.set(key, copy)
          source.push(source[v])
          meshOf[copy] = meshOf[v]
          for (const other of values) other.push(other[v])
          mask[copy] = side
        }
        corners[t + c] = copy
      }
    }
  }
  if (copies.size === 0) return uncut()
  const order = Array.from(source.keys()).sort((a, b) => meshOf[a] - meshOf[b] || a - b)
  const remap = new Int32Array(source.length)
  order.forEach((v, i) => { remap[v] = i })
  const counts = offsets.map(() => 0)
  for (const v of order) counts[meshOf[v]]++
  const cutOffsets = counts.map((_, m) => counts.slice(0, m).reduce((sum, n) => sum + n, 0))
  const cutPositions = new Float32Array(order.length * 3)
  order.forEach((v, i) => cutPositions.set(positions.subarray(source[v] * 3, source[v] * 3 + 3), i * 3))
  return {
    positions: cutPositions,
    indices: Uint32Array.from(corners, (v) => remap[v]),
    offsets: cutOffsets,
    sources: offsets.map((offset, m) => Int32Array.from(order.slice(cutOffsets[m], cutOffsets[m] + counts[m]), (v) => source[v] - offset)),
    painted: painted.map((mask, k) => ({ name: mask.name, values: Float32Array.from(order, (v) => values[k][v]) })),
    copies: Uint32Array.from(source.keys(), (v) => remap[v]).slice(total),
  }
}
