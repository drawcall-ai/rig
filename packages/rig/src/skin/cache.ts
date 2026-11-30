import { CacheEntry } from '@drawcall/cache'
import { REVISION } from 'three'
import { rounded } from '../digest.js'
import { computeWeights } from './worker.js'
import type { SkinSolution } from './weights.js'
import type { SkeletonBone } from './skeleton.js'

/**
 * A solve for bind() that reads the cache, keyed by what the solver gets: `geometry`, a digest that identifies the
 * geometry bind() measures alike in every engine; the bones, their joints rounded as digestModel() rounds transforms;
 * and the resolution. A solve gets the bones through `pieces`, which gives them the pieces they bind in that geometry
 * where the key holds others that determine them.
 */
export function cachedWeights(cachePath: string | undefined, geometry: string, pieces = (bones: readonly SkeletonBone[]) => bones): typeof computeWeights {
  return async (positions, indices, bones, resolution) => {
    const vertices = positions.length / 3
    const entry = new CacheEntry({
      // Bump when the key or the encoded result format changes; the solver code is an input.
      version: 'rig-weights@3',
      basePath: cachePath,
      dependencies: {
        geometry: { value: geometry },
        resolution: { value: resolution },
        // Voxelization uses three's geometry tests
        three: { value: REVISION },
        skeleton: { value: bones.map(({ name, parent, position, pieces }) => ({ name, parent: parent ?? null, position: rounded(position), pieces: pieces ?? null })) },
      },
    })
    const bytes = await entry.load()
    if (bytes) return decode(bytes, vertices)
    const result = await computeWeights(positions, indices, pieces(bones), resolution)
    await entry.save(encode(result))
    return result
  }
}

/** The skin indices, the skin weights, then the report as JSON. */
function encode({ skinIndices, skinWeights, report }: SkinSolution): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(report))
  const bytes = new Uint8Array(skinIndices.byteLength + skinWeights.byteLength + json.byteLength)
  bytes.set(new Uint8Array(skinIndices.buffer, skinIndices.byteOffset, skinIndices.byteLength))
  bytes.set(new Uint8Array(skinWeights.buffer, skinWeights.byteOffset, skinWeights.byteLength), skinIndices.byteLength)
  bytes.set(json, skinIndices.byteLength + skinWeights.byteLength)
  return bytes
}

function decode(bytes: Uint8Array, vertices: number): SkinSolution {
  if (bytes.byteLength < vertices * 24 + 2) throw new Error(`Invalid rig cache entry: ${bytes.byteLength} bytes for ${vertices} vertices`)
  // Copies, since typed arrays need aligned offsets
  const skinIndices = new Uint16Array(bytes.slice(0, vertices * 8).buffer)
  const skinWeights = new Float32Array(bytes.slice(vertices * 8, vertices * 24).buffer)
  return { skinIndices, skinWeights, report: JSON.parse(new TextDecoder().decode(bytes.subarray(vertices * 24))) }
}
