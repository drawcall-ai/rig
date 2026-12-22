/**
 * Skin weights from a voxel volume: a geodesic BFS from each bone line, an orientation-penalized closest bone per
 * inside voxel, a sparse top-4 blur that stops once the weights converge, then each vertex takes its nearest inside
 * cell's top-4 weights. Each bone's distance field folds into a running best right after its BFS, so memory stays flat
 * in the bone count; ties go to the earlier bone line.
 */

import { blur } from './blur.js'
import type { VoxelVolume } from '../measure/voxelize.js'
import type { Vec3 } from '../vec3.js'

/** A deforming bone segment that attracts weights; several lines may share a boneIndex. */
export interface BoneLine {
  start: Vec3
  end: Vec3
  /** Joint index written to JOINTS_0. */
  boneIndex: number
  /** See SkeletonBone.falloff. */
  falloff?: number
}

/** Per inside voxel, up to 4 bones and their weights. */
export interface WeightBuffers {
  bones: Uint8Array
  weights: Float32Array
  count: Uint8Array
}

/** The voxel grid as the blur reads it, and the hard assignment it starts from. */
export interface PreparedSolve {
  grid: Pick<VoxelVolume, 'dimensions' | 'isInsideFlat' | 'insideIndices'> & { flatToLocal: Uint32Array }
  initial: WeightBuffers
  /** The blur changes only the first `free` inside cells. */
  free: number
}

/** Bone indices are stored as bytes in the sparse weights. */
export const MAX_BONES = 256

const EPSILON = 1e-6
/** Penalty for voxels off the ends of a bone rather than beside it. */
const ORIENTATION_WEIGHT = 2
/** The 26 neighbors of a cell as [dx, dy, dz] offsets, and the step cost to each by how many axes it moves along. */
const OFFSETS = new Int32Array(78)
const STEPS = new Float64Array(26)
for (let i = 0, k = 0; i < 27; i++) {
  const [dx, dy, dz] = [Math.floor(i / 9) - 1, (Math.floor(i / 3) % 3) - 1, (i % 3) - 1]
  if (i === 13) continue
  OFFSETS.set([dx, dy, dz], k * 3)
  STEPS[k++] = [0, 1, Math.SQRT2, Math.sqrt(3)][Math.abs(dx) + Math.abs(dy) + Math.abs(dz)]
}

/**
 * Four bone indices and weights per vertex, the weights summing to 1, or all 0 for a vertex no bone reached (such as
 * a shell disconnected from every bone line). `blurIterations` caps the blur passes.
 */
export async function solve(positions: Float32Array, volume: VoxelVolume, lines: BoneLine[], blurIterations = 100) {
  const prepared = assign(volume, lines)
  return sample(positions, volume, prepared.grid.flatToLocal, await blur(prepared, blurIterations))
}

function assign(volume: VoxelVolume, lines: BoneLine[]): PreparedSolve {
  const { isInsideFlat, insideIndices, cellSize, dimensions } = volume
  const [dimX, dimY, dimZ] = dimensions
  const [minX, minY, minZ] = volume.min
  const dimYZ = dimY * dimZ
  const count = insideIndices.length
  const flatToLocal = new Uint32Array(dimX * dimYZ)
  for (let i = 0; i < count; i++) flatToLocal[insideIndices[i]] = i

  const dist = new Float32Array(count)
  const queued = new Uint8Array(count)
  const queue = new Uint32Array(count)
  const bestDist = new Float64Array(count).fill(Infinity)
  const bestBone = new Int16Array(count).fill(-1)

  /** Fills `dist` with each cell's distance, in cells through the solid, from the nearest of `seeds`. */
  const flood = (seeds: Iterable<number>): void => {
    dist.fill(Infinity)
    queued.fill(0)
    let tail = 0
    for (const idx of seeds) {
      const local = flatToLocal[idx]
      if (queued[local]) continue
      dist[local] = 0
      queued[local] = 1
      queue[tail++] = idx
    }
    // FIFO over inside voxels, each enqueued once
    for (let head = 0; head < tail; head++) {
      const idx = queue[head]
      const cx = (idx / dimYZ) | 0
      const cy = ((idx - cx * dimYZ) / dimZ) | 0
      const cz = idx - cx * dimYZ - cy * dimZ
      const current = dist[flatToLocal[idx]]
      for (let k = 0; k < 26; k++) {
        const nx = cx + OFFSETS[k * 3], ny = cy + OFFSETS[k * 3 + 1], nz = cz + OFFSETS[k * 3 + 2], step = STEPS[k]
        if (nx < 0 || nx >= dimX || ny < 0 || ny >= dimY || nz < 0 || nz >= dimZ) continue
        const next = nx * dimYZ + ny * dimZ + nz
        if (!isInsideFlat[next]) continue
        const local = flatToLocal[next]
        if (!(current + step < dist[local])) continue
        dist[local] = current + step
        if (queued[local]) continue
        queued[local] = 1
        queue[tail++] = next
      }
    }
  }

  for (const { start: [sx, sy, sz], end, boneIndex } of lines) {
    const seeds: number[] = []
    const seed = (px: number, py: number, pz: number): void => {
      const x = Math.floor((px - minX) / cellSize)
      const y = Math.floor((py - minY) / cellSize)
      const z = Math.floor((pz - minZ) / cellSize)
      if (x < 0 || x >= dimX || y < 0 || y >= dimY || z < 0 || z >= dimZ) return
      const idx = x * dimYZ + y * dimZ + z
      if (isInsideFlat[idx]) seeds.push(idx)
    }
    const lineX = end[0] - sx, lineY = end[1] - sy, lineZ = end[2] - sz
    const len2 = lineX * lineX + lineY * lineY + lineZ * lineZ
    const len = Math.sqrt(len2)
    // Seed every cell the line passes, sampled at half-cell steps
    const [ux, uy, uz] = len < EPSILON ? [0, 0, 0] : [lineX / len, lineY / len, lineZ / len]
    for (let t = 0; t <= len; t += cellSize * 0.5) seed(sx + ux * t, sy + uy * t, sz + uz * t)

    flood(seeds)

    // Fold into the running best, penalizing voxels that lie along the line's direction rather than beside it
    const inverse = len > EPSILON ? 1 / len : 0
    const dirX = lineX * inverse, dirY = lineY * inverse, dirZ = lineZ * inverse
    for (let local = 0; local < count; local++) {
      const d = dist[local]
      if (d === Infinity) continue
      let adjusted = d
      if (d > EPSILON) {
        const idx = insideIndices[local]
        const x = (idx / dimYZ) | 0
        const y = ((idx - x * dimYZ) / dimZ) | 0
        const voxelX = minX + (x + 0.5) * cellSize
        const voxelY = minY + (y + 0.5) * cellSize
        const voxelZ = minZ + (idx - x * dimYZ - y * dimZ + 0.5) * cellSize
        const t = len2 < EPSILON * EPSILON ? 0
          : Math.max(0, Math.min(1, ((voxelX - sx) * lineX + (voxelY - sy) * lineY + (voxelZ - sz) * lineZ) / len2))
        const toX = voxelX - (sx + lineX * t), toY = voxelY - (sy + lineY * t), toZ = voxelZ - (sz + lineZ * t)
        const toLen = Math.sqrt(toX * toX + toY * toY + toZ * toZ)
        if (toLen > EPSILON) {
          const invLen = 1 / toLen
          adjusted = d * (1 + Math.abs(dirX * toX * invLen + dirY * toY * invLen + dirZ * toZ * invLen) * ORIENTATION_WEIGHT)
        }
      }
      if (adjusted < bestDist[local]) {
        bestDist[local] = adjusted
        bestBone[local] = boneIndex
      }
    }
  }

  // Cells deeper in their bone than its falloff go last, where the blur leaves them
  const pinned = new Uint8Array(count)
  for (const { boneIndex, falloff } of lines) {
    if (falloff === undefined) continue
    flood(insideIndices.filter((_, local) => bestBone[local] !== boneIndex))
    for (let local = 0; local < count; local++) if (bestBone[local] === boneIndex && dist[local] * cellSize > falloff) pinned[local] = 1
  }
  const locals = Uint32Array.from({ length: count }, (_, local) => local)
  const free = locals.filter((local) => !pinned[local])
  const order = [...free, ...locals.filter((local) => pinned[local])]
  const ordered = Uint32Array.from(order, (local) => insideIndices[local])
  ordered.forEach((idx, local) => { flatToLocal[idx] = local })

  const initial: WeightBuffers = { bones: new Uint8Array(count * 4), weights: new Float32Array(count * 4), count: new Uint8Array(count) }
  for (let local = 0; local < count; local++) {
    const bone = bestBone[order[local]]
    if (bone < 0) continue
    initial.bones[local * 4] = bone
    initial.weights[local * 4] = 1
    initial.count[local] = 1
  }
  return { grid: { dimensions, isInsideFlat, insideIndices: ordered, flatToLocal }, initial, free: free.length }
}

/** Each vertex's nearest inside cell's weights, strongest first, equal weights in ascending bone order. */
function sample(positions: Float32Array, volume: VoxelVolume, flatToLocal: Uint32Array, final: WeightBuffers) {
  const vertices = positions.length / 3
  const skinIndices = new Uint16Array(vertices * 4)
  const skinWeights = new Float32Array(vertices * 4)
  for (let v = 0; v < vertices; v++) {
    const cell = nearestInside(volume, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])
    if (cell < 0) continue
    const local = flatToLocal[cell]
    const entries: [number, number][] = []
    for (let i = local * 4; i < local * 4 + final.count[local]; i++) {
      if (final.weights[i] > 0) entries.push([final.bones[i], final.weights[i]])
    }
    entries.sort(([boneA, weightA], [boneB, weightB]) => weightB - weightA || boneA - boneB)
    const inverse = 1 / entries.reduce((sum, [, weight]) => sum + weight, 0)
    entries.forEach(([bone, weight], slot) => {
      skinIndices[v * 4 + slot] = bone
      skinWeights[v * 4 + slot] = weight * inverse
    })
  }
  return { skinIndices, skinWeights }
}

/**
 * The point's cell when it is inside, else the first inside cell on cube shells of growing radius (up to 10) around
 * its cell clamped to the grid, or -1.
 */
function nearestInside({ min, cellSize, dimensions: [dimX, dimY, dimZ], isInsideFlat }: VoxelVolume, px: number, py: number, pz: number): number {
  const inverse = 1 / cellSize
  const x = Math.floor((px - min[0]) * inverse)
  const y = Math.floor((py - min[1]) * inverse)
  const z = Math.floor((pz - min[2]) * inverse)
  const index = (x: number, y: number, z: number) => x * dimY * dimZ + y * dimZ + z
  if (x >= 0 && x < dimX && y >= 0 && y < dimY && z >= 0 && z < dimZ && isInsideFlat[index(x, y, z)]) return index(x, y, z)
  const cx = Math.max(0, Math.min(dimX - 1, x))
  const cy = Math.max(0, Math.min(dimY - 1, y))
  const cz = Math.max(0, Math.min(dimZ - 1, z))
  for (let r = 1; r <= 10; r++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(dimX - 1, cx + r); x++) {
      for (let y = Math.max(0, cy - r); y <= Math.min(dimY - 1, cy + r); y++) {
        for (let z = Math.max(0, cz - r); z <= Math.min(dimZ - 1, cz + r); z++) {
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) === r && isInsideFlat[index(x, y, z)]) return index(x, y, z)
        }
      }
    }
  }
  return -1
}
