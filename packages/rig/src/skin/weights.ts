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
import { paint, type MaskData, type Masks, type Painted } from './mask.js'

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

/** What a solve gives the binding: weight slots index the skeleton's bones, four per vertex. */
export interface SkinSolution {
  skinIndices: Uint16Array<ArrayBuffer>
  skinWeights: Float32Array<ArrayBuffer>
  report: SkinReport
}

/**
 * Skin weights for a triangle soup in world space. Explicit pieces bind rigidly; deforming segments use voxel
 * weights, so a fully rigid skeleton needs no voxelization. Each painted mask is solved against its chains and their
 * anchors only, the body against the unmasked bones in the space the strokes leave it, and every vertex blends them by
 * its mask values. Weight slots index `skeleton`.
 */
export async function computeWeights(
  positions: Float32Array,
  indices: Uint32Array,
  skeleton: readonly SkeletonBone[],
  resolution: number,
  { masks, painted, copies }: MaskData,
): Promise<SkinSolution> {
  const bones = resolveSkeleton(skeleton)
  const { closed, volume } = solid(positions, indices)
  const lines = boneLines(bones)
  const count = positions.length / 3
  const owners = pieceOwners(bones, positions, indices, new Set(copies))
  const pinned = new Set(owners.keys())
  if (!lines.length) {
    if (pinned.size !== count) {
      throw new Error(`rigid skeleton leaves ${count - pinned.size} vertices unassigned; assign every model piece to a bone or add a deforming segment`)
    }
    const skinIndices = new Uint16Array(count * 4)
    const skinWeights = new Float32Array(count * 4)
    bindPieces(owners, skinIndices, skinWeights)
    return { skinIndices, skinWeights, report: { warnings: [], bones: boneReports(bones, positions, skinIndices, skinWeights), closed, volume } }
  }
  const voxels = computeVoxelVolume(positions, indices, resolution)
  const unreached = new Set<number>()
  // Vertices no line of a solve reached go to its nearest line; pieces are settled and do not count
  const solveFor = async (own: BoneLine[], factor?: Float32Array, space = voxels) => {
    const solved = await solve(positions, space, own)
    bindUnreached(positions, solved.skinIndices, solved.skinWeights, own, (v) => !owners.has(v) && (factor ? factor[v] > 0 : true), unreached)
    return solved
  }
  const { skinIndices, skinWeights } = painted.length === 0 ? await solveFor(lines) : blend(count, await maskedParts(bones, lines, painted, unpainted(voxels, masks), solveFor))
  bindPieces(owners, skinIndices, skinWeights)
  const reports = boneReports(bones, positions, skinIndices, skinWeights, voxels)
  const warnings = skinWarnings({ bones, lines, positions, volume: voxels, resolution, skinIndices, skinWeights, reports, pinned, unreached: unreached.size })
  return { skinIndices, skinWeights, report: { warnings, bones: reports, closed, volume } }
}

interface Part {
  skinIndices: Uint16Array
  skinWeights: Float32Array
  /** How much of each vertex this solve skins. */
  factor: Float32Array
}

/**
 * Each mask solved with its chains plus their anchors, and the body with the unmasked bones in `bodySpace`: mask values weigh
 * their solves, and the body gets what they leave (nothing where they sum past 1; blending normalizes the rest).
 */
async function maskedParts(
  bones: ResolvedBone[],
  lines: BoneLine[],
  masks: readonly Painted[],
  bodySpace: VoxelVolume,
  solveFor: (lines: BoneLine[], factor: Float32Array, space?: VoxelVolume) => Promise<{ skinIndices: Uint16Array; skinWeights: Float32Array }>,
): Promise<Part[]> {
  const count = masks[0].values.length
  const total = new Float32Array(count)
  for (const mask of masks) for (let v = 0; v < count; v++) total[v] += mask.values[v]
  const body = total.map((sum) => Math.max(0, 1 - sum))
  const parts: Part[] = []
  for (const { name, values: factor } of masks) {
    if (!factor.some((value) => value > 0)) continue
    const anchors = new Set(bones.flatMap((bone) => (bone.inMask === name && bones[bone.parentIndex].inMask !== name ? [bone.parentIndex] : [])))
    const own = lines.filter((line) => bones[line.boneIndex].inMask === name || anchors.has(line.boneIndex))
    parts.push({ ...(await solveFor(own, factor)), factor })
  }
  if (body.some((value) => value > 0)) {
    const unmasked = lines.filter((line) => bones[line.boneIndex].inMask === undefined)
    if (unmasked.length === 0) throw new Error('masks leave vertices to the body, but every deforming bone is masked')
    parts.push({ ...(await solveFor(unmasked, body, bodySpace)), factor: body })
  }
  return parts
}

/** Sums weighted solves per vertex and keeps the four largest influences, normalized. */
function blend(count: number, parts: Part[]) {
  const skinIndices = new Uint16Array(count * 4)
  const skinWeights = new Float32Array(count * 4)
  const sums = new Map<number, number>()
  for (let v = 0; v < count; v++) {
    sums.clear()
    for (const { skinIndices: ids, skinWeights: values, factor } of parts) {
      if (!(factor[v] > 0)) continue
      for (let k = 0; k < 4; k++) {
        const weight = values[v * 4 + k] * factor[v]
        if (weight > 0) sums.set(ids[v * 4 + k], (sums.get(ids[v * 4 + k]) ?? 0) + weight)
      }
    }
    const top = [...sums].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4)
    const total = top.reduce((sum, [, weight]) => sum + weight, 0)
    top.forEach(([bone, weight], k) => {
      skinIndices[v * 4 + k] = bone
      skinWeights[v * 4 + k] = weight / total
    })
  }
  return { skinIndices, skinWeights }
}

/** Vertices `include` selects that have all-zero weights get weight 1 on the nearest bone line, and join `bound`. */
function bindUnreached(
  positions: Float32Array,
  indices: Uint16Array,
  weights: Float32Array,
  lines: BoneLine[],
  include: (v: number) => boolean,
  bound: Set<number>,
): void {
  for (let v = 0; v < positions.length / 3; v++) {
    if (weights[v * 4] > 0 || !include(v)) continue
    let best = Infinity
    for (const line of lines) {
      const d = segmentDistanceSq(positions, v * 3, line.start, line.end)
      if (d < best) {
        best = d
        indices[v * 4] = line.boneIndex
      }
    }
    weights[v * 4] = 1
    bound.add(v)
  }
}

/** The bone each vertex of a piece in `SkeletonBone.pieces` is pinned to. */
function pieceOwners(bones: ResolvedBone[], positions: Float32Array, indices: Uint32Array, copies: ReadonlySet<number>): Map<number, number> {
  const owners = new Map<number, number>()
  if (!bones.some((bone) => bone.pieces?.length)) return owners
  const pieces = meshPieces(positions, indices, copies)
  const assigned = new Map<number, string>()
  bones.forEach((bone, b) => {
    for (const index of bone.pieces ?? []) {
      const owner = assigned.get(index)
      if (owner !== undefined) throw new Error(`piece ${index} is assigned to both "${owner}" and "${bone.name}"; assign each piece to only one bone`)
      const piece = pieces[index]
      if (!piece) throw new Error(`bone "${bone.name}" names piece ${index}, but the model has ${pieces.length} pieces (0..${pieces.length - 1})`)
      assigned.set(index, bone.name)
      for (const v of piece.vertices) owners.set(v, b)
    }
  })
  return owners
}

/** Pinned vertices get their bone 100%. */
function bindPieces(owners: Map<number, number>, skinIndices: Uint16Array, skinWeights: Float32Array): void {
  for (const [v, bone] of owners) {
    skinIndices.fill(0, v * 4, v * 4 + 4).fill(bone, v * 4, v * 4 + 1)
    skinWeights.fill(0, v * 4, v * 4 + 4).fill(1, v * 4, v * 4 + 1)
  }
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

/**
 * The cells the masks leave to the body: strokes paint space as they paint vertices, so a garment's filled inside does
 * not join the limbs it covers, such as two boots under a skirt.
 */
function unpainted(voxels: VoxelVolume, masks: Masks): VoxelVolume {
  const { min, cellSize, dimensions: [, dimY, dimZ], insideIndices } = voxels
  const centers = new Float32Array(insideIndices.length * 3)
  insideIndices.forEach((idx, i) => {
    const x = Math.floor(idx / (dimY * dimZ)), y = Math.floor(idx / dimZ) % dimY, z = idx % dimZ
    centers.set([min[0] + (x + 0.5) * cellSize, min[1] + (y + 0.5) * cellSize, min[2] + (z + 0.5) * cellSize], i * 3)
  })
  const total = new Float32Array(insideIndices.length)
  for (const { values } of paint(masks, centers)) values.forEach((value, i) => { total[i] += value })
  const isInsideFlat = voxels.isInsideFlat.slice()
  insideIndices.forEach((idx, i) => { if (total[i] >= 1) isInsideFlat[idx] = 0 })
  return { ...voxels, isInsideFlat, insideIndices: insideIndices.filter((idx) => isInsideFlat[idx]) }
}
