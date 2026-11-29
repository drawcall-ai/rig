import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { computeVoxelVolume } from '../src/measure/voxelize.js'
import { solve } from '../src/skin/solve.js'
import { makeCapsule, makeCapsuleBones } from './capsule.js'

function hash(...arrays: ArrayBufferView[]): string {
  const digest = createHash('sha256')
  for (const array of arrays) digest.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
  return digest.digest('hex').slice(0, 16)
}

// Voxels and weights are deterministic down to the bit, so any change to them shows here and must be deliberate.
// The cases cover a capped blur, the blur's early exit, and the hard assignment without blur.
const mesh = makeCapsule()
for (const { resolution, blur, voxels, weights } of [
  { resolution: 48, blur: 10, voxels: '31cc9e70fdaf8249', weights: 'ab25584576aa19b9' },
  { resolution: 32, blur: 100, voxels: '430936502c65c323', weights: '563341db4048dbec' },
  { resolution: 48, blur: 0, voxels: '31cc9e70fdaf8249', weights: '1248889ab599d8c5' },
]) {
  const volume = computeVoxelVolume(mesh.positions, mesh.indices, resolution)
  assert.equal(hash(volume.isInsideFlat), voxels, `resolution ${resolution}: voxels`)
  const { skinIndices, skinWeights } = await solve(mesh.positions, volume, makeCapsuleBones(), blur)
  assert.equal(hash(skinIndices, skinWeights), weights, `resolution ${resolution}, blur ${blur}: weights`)
}
console.log('solve.test.ts passed')
