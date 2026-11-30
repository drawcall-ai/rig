import { CacheEntry } from '@drawcall/cache'
import { REVISION } from 'three'
import { computeWeights } from './worker.js'
import type { SkinSolution } from './weights.js'

/** Keyed by the solver's inputs, the geometry a load creates rather than how it creates it. */
export function cachedWeights(cachePath: string | undefined): typeof computeWeights {
  return async (positions, indices, skeleton, resolution) => {
    const vertices = positions.length / 3
    const entry = new CacheEntry({
      // Bump when solver behavior or the encoded result format changes.
      version: 'rig-weights@2',
      basePath: cachePath,
      dependencies: {
        positions: { value: await digest(positions) },
        indices: { value: await digest(indices) },
        resolution: { value: resolution },
        // Voxelization uses three's geometry tests
        three: { value: REVISION },
        skeleton: { value: skeleton.map(({ name, parent, position, pieces }) => ({ name, parent: parent ?? null, position, pieces: pieces ?? null })) },
      },
    })
    const bytes = await entry.load()
    if (bytes) return decode(bytes, vertices)
    const result = await computeWeights(positions, indices, skeleton, resolution)
    await entry.save(encode(result))
    return result
  }
}

async function digest(bytes: BufferSource): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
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
