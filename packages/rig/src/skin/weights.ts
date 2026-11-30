/**
 * The solver core, independent of any scene format: world-space triangles and
 * a skeleton in, per-vertex skin weights and a report with warnings out.
 */

import { meshPieces } from '../measure/topology.js'
import { solid } from '../measure/solid.js'
import { cellAt, computeVoxelVolume, isInside, type VoxelVolume } from '../measure/voxelize.js'
import { segmentDistanceSq, type Vec3 } from '../vec3.js'
import { boneLength, boneLines, resolveSkeleton, type ResolvedBone, type SkeletonBone } from './skeleton.js'
import { solve, type BoneLine } from './solve.js'
import { skinWarnings } from './warnings.js'

export interface BoneReport {
  name: string
  /** Share of the segment inside the mesh volume, 0..1; only the inside part attracts weights. */
  inside: number
  /** Vertices whose largest weight is this bone. */
  vertices: number
  /** Vertices with at least 10% weight on this bone. */
  weighted: number
  /** World bounds of the `vertices` (null when none). */
  min: Vec3 | null
  max: Vec3 | null
}

export interface SkinReport {
  /** What the solver found that may need a change, one entry per cause. */
  warnings: string[]
  bones: BoneReport[]
  /**
   * Whether the mesh is watertight and consistently wound: after merging coincident vertices, every edge
   * a -> b is used by exactly one triangle and b -> a by exactly one. Solids touching along an edge count as open.
   */
  closed: boolean
  /**
   * The enclosed volume in cubic world units (the model's own units under an unscaled container, as with
   * CachedRigLoader; m³ for a model in meters), exact for the triangles. Null when the mesh is not closed.
   */
  volume: number | null
}

/** What a solve gives skin(): weight slots index the skeleton's bones, four per vertex. */
export interface SkinSolution {
  skinIndices: Uint16Array<ArrayBuffer>
  skinWeights: Float32Array<ArrayBuffer>
  report: SkinReport
}

/**
 * Skin weights for a triangle soup in world space. Explicit pieces bind rigidly; deforming segments use voxel
 * weights, so a fully rigid skeleton needs no voxelization. Weight slots index `skeleton`.
 */
export async function computeWeights(
  positions: Float32Array,
  indices: Uint32Array,
  skeleton: readonly SkeletonBone[],
  resolution: number,
): Promise<SkinSolution> {
  const bones = resolveSkeleton(skeleton)
  const { closed, volume } = solid(positions, indices)
  const lines = boneLines(bones)
  const count = positions.length / 3
  const voxels = lines.length ? computeVoxelVolume(positions, indices, resolution) : undefined
  const { skinIndices, skinWeights } = voxels ? await solve(positions, voxels, lines)
    : { skinIndices: new Uint16Array(count * 4), skinWeights: new Float32Array(count * 4) }
  // Pieces first: their vertices are settled and must not count as unreached or bleeding
  const pinned = bindPieces(bones, positions, indices, skinIndices, skinWeights)
  if (!voxels) {
    if (pinned.size !== count) {
      throw new Error(`rigid skeleton leaves ${count - pinned.size} vertices unassigned; assign every model piece to a bone or add a deforming segment`)
    }
    return { skinIndices, skinWeights, report: { warnings: [], bones: boneReports(bones, positions, skinIndices, skinWeights), closed, volume } }
  }
  const unreached = bindUnreached(positions, skinIndices, skinWeights, lines)
  const reports = boneReports(bones, positions, skinIndices, skinWeights, voxels)
  const warnings = skinWarnings({ bones, lines, positions, volume: voxels, resolution, skinIndices, skinWeights, reports, pinned, unreached })
  return { skinIndices, skinWeights, report: { warnings, bones: reports, closed, volume } }
}

/** Vertices with all-zero weights get weight 1 on the nearest bone line. */
function bindUnreached(positions: Float32Array, indices: Uint16Array, weights: Float32Array, lines: BoneLine[]): number {
  let count = 0
  for (let v = 0; v < positions.length / 3; v++) {
    if (weights[v * 4] > 0) continue
    let best = Infinity
    for (const line of lines) {
      const d = segmentDistanceSq(positions, v * 3, line.start, line.end)
      if (d < best) {
        best = d
        indices[v * 4] = line.boneIndex
      }
    }
    weights[v * 4] = 1
    count++
  }
  return count
}

/** Bones with `pieces` get those separate mesh pieces 100%. Returns the vertices bound this way. */
function bindPieces(bones: ResolvedBone[], positions: Float32Array, indices: Uint32Array, skinIndices: Uint16Array, skinWeights: Float32Array): Set<number> {
  const pinned = new Set<number>()
  if (!bones.some((bone) => bone.pieces?.length)) return pinned
  const pieces = meshPieces(positions, indices)
  const owners = new Map<number, string>()
  bones.forEach((bone, b) => {
    for (const index of bone.pieces ?? []) {
      const owner = owners.get(index)
      if (owner !== undefined) throw new Error(`piece ${index} is assigned to both "${owner}" and "${bone.name}"; assign each piece to only one bone`)
      const piece = pieces[index]
      if (!piece) throw new Error(`bone "${bone.name}" names piece ${index}, but the model has ${pieces.length} pieces (0..${pieces.length - 1})`)
      owners.set(index, bone.name)
      for (const v of piece.vertices) {
        pinned.add(v)
        skinIndices.fill(0, v * 4, v * 4 + 4).fill(b, v * 4, v * 4 + 1)
        skinWeights.fill(0, v * 4, v * 4 + 4).fill(1, v * 4, v * 4 + 1)
      }
    }
  })
  return pinned
}

function boneReports(bones: ResolvedBone[], positions: Float32Array, skinIndices: Uint16Array, skinWeights: Float32Array, voxels?: VoxelVolume): BoneReport[] {
  const reports: BoneReport[] = bones.map((bone) => ({
    name: bone.name,
    inside: voxels && bone.deform ? insideFraction(voxels, bone) : 0,
    vertices: 0,
    weighted: 0,
    min: null,
    max: null,
  }))
  for (let v = 0; v < positions.length / 3; v++) {
    let slot = 0
    for (let k = 0; k < 4; k++) {
      if (skinWeights[v * 4 + k] >= 0.1) reports[skinIndices[v * 4 + k]].weighted++
      if (skinWeights[v * 4 + k] > skinWeights[v * 4 + slot]) slot = k
    }
    const report = reports[skinIndices[v * 4 + slot]]
    report.vertices++
    const p: Vec3 = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]
    report.min = report.min ? [Math.min(report.min[0], p[0]), Math.min(report.min[1], p[1]), Math.min(report.min[2], p[2])] : p
    report.max = report.max ? [Math.max(report.max[0], p[0]), Math.max(report.max[1], p[1]), Math.max(report.max[2], p[2])] : [...p]
  }
  return reports
}

/** Samples the segment at half-cell steps, like the solver's seeding. */
function insideFraction(voxels: VoxelVolume, bone: ResolvedBone): number {
  const { position: start, tail: end } = bone
  const steps = Math.max(1, Math.ceil(boneLength(bone) / (voxels.cellSize * 0.5)))
  let inside = 0
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    if (isInside(voxels, cellAt(voxels, [0, 1, 2].map((a) => start[a] + (end[a] - start[a]) * t)))) inside++
  }
  return inside / (steps + 1)
}
