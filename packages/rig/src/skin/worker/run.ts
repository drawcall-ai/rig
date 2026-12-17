import { listen } from '#listen'
import { computeWeights } from '../weights.js'
import type { Job } from '../worker.js'

listen(
  ({ positions, indices, skeleton, resolution, maskData }: Job) => computeWeights(positions, indices, skeleton, resolution, maskData),
  (result) => [result.skinIndices.buffer, result.skinWeights.buffer],
)
