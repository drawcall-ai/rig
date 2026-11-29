/** Voxelizes and solves a dense capsule at resolution 256: pnpm --filter @drawcall/rig bench */

import { computeVoxelVolume } from '../src/measure/voxelize.js'
import { solve } from '../src/skin/solve.js'
import { makeCapsule, makeCapsuleBones } from '../test/capsule.js'

// Dense rings approximate a real character's ~200k vertices
const mesh = makeCapsule({ radialSegments: 320, capRings: 80, bodyRings: 300 })
let start = performance.now()
const volume = computeVoxelVolume(mesh.positions, mesh.indices, 256)
console.log(`${mesh.positions.length / 3} vertices, ${volume.dimensions.join('x')} grid, ${volume.insideIndices.length} inside: voxelize ${(performance.now() - start).toFixed(0)}ms`)
start = performance.now()
await solve(mesh.positions, volume, makeCapsuleBones())
console.log(`solve ${(performance.now() - start).toFixed(0)}ms, rss ${(process.memoryUsage.rss() / 1024 / 1024).toFixed(0)}MB`)
