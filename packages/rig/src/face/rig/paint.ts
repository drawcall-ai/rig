/** Paints over the face material's maps around the eye openings. */

import * as THREE from 'three'
import type { Eye } from './anatomy.js'
import { harmonic } from './graph.js'
import type { Surface } from './surface.js'
import { pixels, readable, type Paint, type Pixels } from '../texture.js'

/**
 * Patches for the face material's maps: the color map filled smoothly over each opening and the painted lash line around it, and the
 * normal map flattened there, as a closing lid stretches what lies at its rim across the eye.
 */
export function paint(s: Surface, eyes: Eye[], material: THREE.Material): { paint: Paint[]; normalPaint: Paint[] } {
  const map = 'map' in material && material.map instanceof THREE.Texture ? material.map : null
  const normalMap = 'normalMap' in material && material.normalMap instanceof THREE.Texture ? material.normalMap : null
  const uv = s.attributes.get('uv')?.data
  if (!uv) return { paint: [], normalPaint: [] }
  // the color map is required to be read through uv channel 0 and readable, so the eyes are never left painted on; the
  // normal map is optional, so one that is not is left as it is
  const normalPaint = normalMap?.channel === 0 && readable(normalMap) ? flatten(s, uv, normalMap, eyes) : []
  if (!map) return { paint: [], normalPaint }
  if (map.channel !== 0) throw new Error(`face: the face's color map reads uv channel ${map.channel}; the face rig paints through channel 0`)
  return { paint: fill(s, uv, map, pixels(map), eyes), normalPaint }
}

/**
 * Patches filling `map` over each opening and its painted lash line with a membrane stretched from the skin around:
 * painted eye and lashes, which a closing lid fans across the eye in streaks, give way to the surrounding skin.
 */
function fill(s: Surface, uv: number[], map: THREE.Texture, image: Pixels, eyes: Eye[]): Paint[] {
  const { data, width: W, height: H } = image
  const weights = field(s, uv, map, image, eyes, 1.25, 1.75)
  const list = [...weights.keys()]
  const node = new Map(list.map((i, n) => [i, n]))
  const adj = list.map((i) => neighbors(i, W, H).flatMap((j) => node.get(j) ?? []))
  const active = new Uint8Array(list.length).fill(1)
  const channels = [0, 1, 2].map((k) => {
    const fixed = new Map(list.flatMap((i, n): [number, number][] => weights.get(i) ? [] : [[n, data[i * 4 + k]]]))
    if (!fixed.size) throw new Error('face: no skin around the eyes on the map')
    const mean = [...fixed.values()].reduce((a, b) => a + b, 0) / fixed.size
    // enough sweeps for maps up to 4k; finer maps leave the fill smooth but short of converged
    return harmonic(adj, fixed, active, 600, mean)
  })
  return blend(image, weights, (i) => channels.map((c) => c[node.get(i) ?? 0]))
}

/**
 * Patches flattening `normalMap` around each opening: the rim and the skin seated around it carry the painted eye's
 * relief across the lids in radial streaks. Flat within 1.2 times the opening's size, easing back by 2.2.
 */
function flatten(s: Surface, uv: number[], normalMap: THREE.Texture, eyes: Eye[]): Paint[] {
  const image = pixels(normalMap)
  return blend(image, field(s, uv, normalMap, image, eyes, 1.2, 2.2), () => [128, 128, 255])
}

/** The pixels beside pixel `i` of a `W`×`H` image, not wrapping across its edges. */
function neighbors(i: number, W: number, H: number): number[] {
  return [i % W ? i - 1 : -1, (i + 1) % W ? i + 1 : -1, i - W, i + W].filter((j) => j >= 0 && j < W * H)
}

/**
 * Per pixel of `texture` under the skin near the openings, how much it is painted over: 1 within `inner` times an
 * opening's size, easing to 0 at `outer`; pixels a little farther out are listed at 0, as the fill's boundary.
 */
function field(s: Surface, uv: number[], texture: THREE.Texture, { width: W, height: H }: Pixels, eyes: Eye[], inner: number, outer: number): Map<number, number> {
  const size = (v: number) => {
    const p = s.point(v)
    return Math.min(...eyes.map((eye) => p.x < eye.center.x ? Infinity : Math.hypot((p.y - eye.y) / eye.halfHeight, (p.z - eye.z) / eye.halfWidth)))
  }
  const at = new THREE.Vector2()
  const pixel = (v: number): [number, number] => {
    texture.transformUv(at.set(uv[v * 2], uv[v * 2 + 1]))
    return [at.x * W - 0.5, at.y * H - 0.5]
  }
  const out = new Map<number, number>()
  // every texel some triangle covers, so the gutter growth below stays off other islands
  const covered = new Set<number>()
  for (let t = 0; t < s.triangles.length; t += 3) {
    const corners = [s.triangles[t], s.triangles[t + 1], s.triangles[t + 2]]
    const sizes = corners.map(size)
    const near = Math.min(...sizes) <= outer + 0.3
    const [wa, wb, wc] = sizes.map((q) => 1 - THREE.MathUtils.smoothstep(q, inner, outer))
    const [[ax, ay], [bx, by], [cx, cy]] = corners.map(pixel)
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (!area) continue
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(H - 1, Math.ceil(Math.max(ay, by, cy))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx))); x++) {
        const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area
        const v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area
        if (u < 0 || v < 0 || u + v > 1) continue
        const i = y * W + x
        covered.add(i)
        if (near) out.set(i, Math.max(out.get(i) ?? 0, wa * u + wb * v + wc * (1 - u - v)))
      }
    }
  }
  // the gutter beside pixels painted over takes their weight, as filtering and mipmaps blend it in
  for (let grow = 0; grow < 3; grow++) {
    for (const [i, w] of [...out]) if (w) for (const j of neighbors(i, W, H)) if (!covered.has(j) && !out.has(j)) out.set(j, w)
  }
  return out
}

/** Patches are tiles of this many pixels square, clipped to the image. */
const TILE = 32

/** `image` blended toward `target(pixel)` by each pixel's weight, as one patch per tile it touches. */
function blend({ data, width: W, height: H }: Pixels, weights: Map<number, number>, target: (i: number) => number[]): Paint[] {
  // tiles by their first pixel
  const tiles = new Set<number>()
  for (const [i, m] of weights) {
    if (!m) continue
    target(i).forEach((level, k) => { data[i * 4 + k] += (level - data[i * 4 + k]) * m })
    const x = i % W, y = (i - x) / W
    tiles.add((y - y % TILE) * W + x - x % TILE)
  }
  return [...tiles].map((tile) => {
    const x = tile % W, y = (tile - x) / W
    const width = Math.min(TILE, W - x), height = Math.min(TILE, H - y)
    const out = new Uint8ClampedArray(width * height * 4)
    for (let r = 0; r < height; r++) out.set(data.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + width) * 4), r * width * 4)
    return { x, y, width, height, data: out }
  })
}
