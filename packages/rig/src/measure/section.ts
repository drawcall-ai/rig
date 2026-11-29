/** Cross-sections of a voxel volume: the separate solid regions where a plane cuts the model, in world space. */

import type * as THREE from 'three'
import { gather } from './soup.js'
import { checkResolution, computeVoxelVolume, isInside, type VoxelVolume } from './voxelize.js'

export type Axis = 'x' | 'y' | 'z'

export const AXES: Axis[] = ['x', 'y', 'z']

export interface Region {
  /** Solid cells in the region (area = cells * cellSize^2). */
  cells: number
  /** World-space [x, y, z] centroid and bounds; the cut axis holds the cut layer's `value`. Usable as a joint position. */
  center: [number, number, number]
  min: [number, number, number]
  max: [number, number, number]
}

export interface Section {
  axis: Axis
  /** World coordinate of the cell layer actually cut (the one containing the requested value), or the requested value when the plane lies outside the volume. */
  value: number
  /** Separate solid regions, largest first; empty when the plane misses the solid. */
  regions: Region[]
}

/** A cutting plane, given by its one axis: { y: 0.5 } is the plane y = 0.5. */
export type Plane = { x: number } | { y: number } | { z: number }

/**
 * The solid regions where each plane cuts the scene, e.g. section(scene, [{ y: 0.3 }, { y: 0.6 }]): one result per
 * plane, in order, from one voxelization; at knee height one region per leg. Measures the scene in its current pose.
 * Resolution = voxels along the longest axis (default 128).
 */
export function section(object: THREE.Object3D, planes: Plane[], resolution = 128): Section[] {
  if (!Array.isArray(planes) || planes.length === 0) {
    throw new Error(`section takes a non-empty list of planes, each named by its axis, e.g. section(scene, [{ y: 0.3 }, { y: 0.6 }]); got ${JSON.stringify(planes)}`)
  }
  const cuts = planes.map((plane: unknown, i): [Axis, number] => {
    const entries = typeof plane === 'object' && plane !== null ? Object.entries(plane) : []
    const axis = AXES.find((a) => a === entries[0]?.[0])
    const value: unknown = entries[0]?.[1]
    if (entries.length === 1 && axis && typeof value === 'number' && Number.isFinite(value)) return [axis, value]
    throw new Error(`section: plane ${i} must name exactly one axis, e.g. { y: 0.5 }; got ${JSON.stringify(plane)}`)
  })
  checkResolution(resolution, 'section(scene, [{ y: 0.5 }], 256)')
  const soup = gather(object)
  const volume = computeVoxelVolume(soup.positions, soup.indices, resolution)
  return cuts.map(([axis, value]) => cut(volume, axis, value))
}

/** Connected solid regions (8-connected) of the cell layer containing axis = value; none outside the volume. */
function cut(volume: VoxelVolume, axis: Axis, value: number): Section {
  const a = AXES.indexOf(axis)
  const layer = Math.floor((value - volume.min[a]) / volume.cellSize)
  if (layer < 0 || layer >= volume.dimensions[a]) return { axis, value, regions: [] }
  // The in-plane axes, as a camera looking along the cut axis sees them
  const [h, v] = { x: [2, 1], y: [0, 2], z: [0, 1] }[axis]
  const [width, height] = [volume.dimensions[h], volume.dimensions[v]]
  const world = (axis: number, cell: number) => volume.min[axis] + (cell + 0.5) * volume.cellSize
  const point = (x: number, y: number): [number, number, number] => {
    const p: [number, number, number] = [0, 0, 0]
    p[a] = world(a, layer)
    p[h] = world(h, x)
    p[v] = world(v, y)
    return p
  }
  const solid = (x: number, y: number) => {
    const cell = [0, 0, 0]
    cell[a] = layer
    cell[h] = x
    cell[v] = y
    return isInside(volume, cell)
  }

  const seen = new Uint8Array(width * height)
  const regions: Region[] = []
  for (let start = 0; start < width * height; start++) {
    if (seen[start] || !solid(start % width, Math.floor(start / width))) continue
    seen[start] = 1
    const cells = [start]
    let sumX = 0, sumY = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const c of cells) {
      const [x, y] = [c % width, Math.floor(c / width)]
      sumX += x
      sumY += y
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy]
          if (nx < 0 || ny < 0 || nx >= width || ny >= height || seen[ny * width + nx] || !solid(nx, ny)) continue
          seen[ny * width + nx] = 1
          cells.push(ny * width + nx)
        }
      }
    }
    const n = cells.length
    regions.push({ cells: n, center: point(sumX / n, sumY / n), min: point(minX, minY), max: point(maxX, maxY) })
  }
  return { axis, value: world(a, layer), regions: regions.sort((p, q) => q.cells - p.cells) }
}
