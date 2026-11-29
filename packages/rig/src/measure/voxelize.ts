/**
 * Solid voxelization of a triangle soup: mark every cell a triangle touches, then fill cells enclosed by surface in
 * all six axis directions. Grid order is x-major: index = x * dimY * dimZ + y * dimZ + z.
 */

import { Box3, BufferAttribute, Triangle } from 'three'

export interface VoxelVolume {
  /** Bounding box min corner in world space */
  min: [number, number, number]
  /** The size of each cubic cell */
  cellSize: number
  /** The number of cells in each dimension [x, y, z] */
  dimensions: [number, number, number]
  /** Flat grid: 1 where the cell is on or inside the surface */
  isInsideFlat: Uint8Array
  /** Flat indices of inside voxels */
  insideIndices: Uint32Array
}

/** `resolution` cells along the longest axis. */
export function computeVoxelVolume(positions: Float32Array, indices: Uint32Array, resolution: number): VoxelVolume {
  const bounds = new Box3().setFromBufferAttribute(new BufferAttribute(positions, 3))
  const size = [bounds.max.x - bounds.min.x, bounds.max.y - bounds.min.y, bounds.max.z - bounds.min.z]
  const cellSize = Math.max(...size) / resolution
  if (!(cellSize > 0)) throw new Error('cannot voxelize: mesh has no extent')
  // At least one cell per axis so flat meshes (a plane) still voxelize
  const cells = (a: number) => Math.max(1, Math.ceil(size[a] / cellSize))
  const dimensions: [number, number, number] = [cells(0), cells(1), cells(2)]
  const min = bounds.min.toArray()
  const surface = markSurface(min, dimensions, cellSize, positions, indices)
  const isInsideFlat = fill(surface, dimensions)
  const inside: number[] = []
  isInsideFlat.forEach((value, index) => value && inside.push(index))
  return { min, cellSize, dimensions, isInsideFlat, insideIndices: new Uint32Array(inside) }
}

/**
 * Throws on anything but a positive integer, showing the call to write: scripts pass it positionally, and e.g.
 * { resolution: 512 } gives NaN cells.
 */
export function checkResolution(resolution: number, example: string): void {
  if (!Number.isInteger(resolution) || resolution <= 0) throw new Error(`resolution must be a positive integer, e.g. ${example}; got ${JSON.stringify(resolution)}`)
}

/** The [x, y, z] cell containing a world point; may lie outside the grid. */
export function cellAt(volume: VoxelVolume, point: readonly number[]): [number, number, number] {
  const cell = (a: number) => Math.floor((point[a] - volume.min[a]) / volume.cellSize)
  return [cell(0), cell(1), cell(2)]
}

/** Whether a cell is on or inside the surface; false outside the grid. */
export function isInside(volume: VoxelVolume, [x, y, z]: readonly number[]): boolean {
  const [dimX, dimY, dimZ] = volume.dimensions
  if (x < 0 || y < 0 || z < 0 || x >= dimX || y >= dimY || z >= dimZ) return false
  return volume.isInsideFlat[x * dimY * dimZ + y * dimZ + z] === 1
}

/** Cells each triangle's bounds cover that it intersects; a face on the top bounding plane falls in the last cell. */
function markSurface(min: number[], dimensions: number[], cellSize: number, positions: Float32Array, indices: Uint32Array): Uint8Array {
  const [dimX, dimY, dimZ] = dimensions
  const surface = new Uint8Array(dimX * dimY * dimZ)
  const attribute = new BufferAttribute(positions, 3)
  const triangle = new Triangle()
  const bounds = new Box3()
  const cell = new Box3()
  const inverse = 1 / cellSize
  const range = (value: number, a: number) => Math.min(dimensions[a] - 1, Math.max(0, Math.floor((value - min[a]) * inverse)))
  for (let f = 0; f < indices.length; f += 3) {
    triangle.setFromAttributeAndIndices(attribute, indices[f], indices[f + 1], indices[f + 2])
    bounds.setFromPoints([triangle.a, triangle.b, triangle.c])
    const [x0, y0, z0] = bounds.min.toArray().map(range)
    const [x1, y1, z1] = bounds.max.toArray().map(range)
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        for (let z = z0; z <= z1; z++) {
          const index = x * dimY * dimZ + y * dimZ + z
          if (surface[index]) continue
          cell.min.set(min[0] + x * cellSize, min[1] + y * cellSize, min[2] + z * cellSize)
          cell.max.set(cell.min.x + cellSize, cell.min.y + cellSize, cell.min.z + cellSize)
          // A triangle within one cell's range is in that cell
          const single = x0 === x1 && y0 === y1 && z0 === z1
          if (single || cell.containsPoint(triangle.a) || cell.containsPoint(triangle.b) || cell.containsPoint(triangle.c) || cell.intersectsTriangle(triangle)) surface[index] = 1
        }
      }
    }
  }
  return surface
}

/** Surface cells, and cells with surface in all six axis directions. */
function fill(surface: Uint8Array, dimensions: number[]): Uint8Array {
  const strides = [dimensions[1] * dimensions[2], dimensions[2], 1]
  const flags = new Uint8Array(surface.length)
  for (let axis = 0; axis < 3; axis++) {
    const [stride, length] = [strides[axis], dimensions[axis]]
    for (let start = 0; start < surface.length; start++) {
      // Each line along this axis, from its first cell
      if (Math.floor(start / stride) % length !== 0) continue
      for (const [first, step, bit] of [[0, 1, 2], [length - 1, -1, 1]]) {
        let found = false
        for (let i = first; i >= 0 && i < length; i += step) {
          const index = start + i * stride
          found ||= surface[index] === 1
          if (found) flags[index] |= bit << (2 * axis)
        }
      }
    }
  }
  return surface.map((value, index) => Number(value === 1 || flags[index] === 63))
}
