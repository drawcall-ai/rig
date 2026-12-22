import { CacheEntry } from '@drawcall/cache'
import { REVISION } from 'three'
import { rounded } from '../digest.js'
import { computeWeights } from './worker.js'
import type { SkinSolution } from './weights.js'
import type { SkeletonBone } from './skeleton.js'
import type { Masks } from './mask.js'

/**
 * A solve for bind() that reads the cache, keyed by what the solver gets: `geometry`, a digest that identifies the
 * geometry bind() measures alike in every engine; the bones, their joints rounded as digestModel() rounds transforms;
 * the resolution; and the masks, which with the geometry determine the vertices their cut copies. A solve gets the bones
 * through `pieces`, which gives them the pieces they bind in that geometry where the key holds others that determine them.
 */
export function cachedWeights(geometry: string, masks: Masks, pieces = (bones: readonly SkeletonBone[]) => bones): typeof computeWeights {
  return async (positions, indices, bones, resolution, maskData) => {
    const vertices = positions.length / 3
    const entry = new CacheEntry({
      // Bump for solver or format changes.
      version: '@drawcall/rig/weights@5',
      inputs: {
        geometry,
        resolution,
        three: REVISION,
        // Masks and falloffs add fields only where used, so rigs without them keep their cached weights
        skeleton: bones.map(({ name, parent, position, pieces, mask, falloff }) => ({ name, parent: parent ?? null, position: rounded(position), pieces: pieces ?? null, ...(mask === undefined ? {} : { mask }), ...(falloff === undefined ? {} : { falloff: rounded([falloff])[0] }) })),
        ...(Object.keys(masks).length === 0 ? {} : { masks }),
      },
      compute: async () => ({ 'weights.bin': encode(await computeWeights(positions, indices, pieces(bones), resolution, maskData)) }),
    })
    return decode(await entry.load('weights.bin'), vertices)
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
  // The report's JSON starts right after the weights only when the vertex counts match
  if (bytes.byteLength < vertices * 24 + 2 || bytes[vertices * 24] !== 0x7b) {
    // A hard mask edge exactly on a vertex can cut differently where rotations round differently, as Euler angles do
    throw new Error(`rig cache entry does not hold weights for ${vertices} vertices: a hard mask edge cut the model differently than when the weights were computed; move the edge off the vertices it touches`)
  }
  // Copies, since typed arrays need aligned offsets
  const skinIndices = new Uint16Array(bytes.slice(0, vertices * 8).buffer)
  const skinWeights = new Float32Array(bytes.slice(vertices * 8, vertices * 24).buffer)
  return { skinIndices, skinWeights, report: JSON.parse(new TextDecoder().decode(bytes.subarray(vertices * 24))) }
}
