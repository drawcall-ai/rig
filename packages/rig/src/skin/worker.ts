import { createWorker } from '#worker'
import type { SkeletonBone } from './skeleton.js'
import type { SkinSolution } from './weights.js'
import type { MaskData } from './mask.js'

export interface Job {
  positions: Float32Array<ArrayBuffer>
  indices: Uint32Array<ArrayBuffer>
  skeleton: readonly SkeletonBone[]
  resolution: number
  maskData: MaskData
}

export interface Callbacks<T> {
  result(value: T): void
  error(error: Error): void
}

export type Reply<T> = { result: T } | { error: Error }

export interface WorkerHandle<T> {
  postMessage(job: T, transfer: ArrayBuffer[]): void
  terminate(): void | Promise<number>
}

/** Consumes the triangle buffers. Each job owns its worker, including on failure. */
export async function computeWeights(
  positions: Float32Array<ArrayBuffer>,
  indices: Uint32Array<ArrayBuffer>,
  skeleton: readonly SkeletonBone[],
  resolution: number,
  maskData: MaskData,
): Promise<SkinSolution> {
  let worker: WorkerHandle<Job> | undefined
  try {
    return await new Promise<SkinSolution>((resolve, reject) => {
      worker = createWorker({ result: resolve, error: reject })
      const buffers = [positions.buffer, indices.buffer, maskData.copies.buffer, ...maskData.painted.map((mask) => mask.values.buffer)]
      worker.postMessage({ positions, indices, skeleton, resolution, maskData }, buffers)
    })
  } finally {
    await worker?.terminate()
  }
}
