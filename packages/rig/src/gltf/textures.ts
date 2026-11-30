import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { collect, dispose } from '../resources.js'

/** GLTFLoader treats failed images as optional; a rig must preserve its source appearance. */
export function requireTextures(parser: GLTFParser): GLTFLoaderPlugin {
  const failures: Error[] = []
  const original = parser.loadTextureImage.bind(parser)
  parser.loadTextureImage = async (textureIndex, sourceIndex, loader) => {
    const texture = await original(textureIndex, sourceIndex, loader)
    if (!texture) failures.push(new Error(`ModelLoader: failed to load texture ${textureIndex} (image ${sourceIndex})`))
    return texture
  }
  return {
    name: 'rig_require_textures',
    async afterRoot(result) {
      if (!failures.length) return
      const owned = new Set<{ dispose(): void }>()
      for (const scene of result.scenes) collect(scene, owned)
      dispose(owned)
      throw new AggregateError(failures, 'ModelLoader: source textures failed to load')
    },
  }
}
