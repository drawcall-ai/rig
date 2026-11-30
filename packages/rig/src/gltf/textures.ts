import { LoaderUtils } from 'three'
import type { GLTFLoaderPlugin, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { digest } from '../digest.js'
import { collect, dispose } from '../resources.js'

/**
 * GLTFLoader treats failed images as optional; a rig must preserve its source appearance. Also gives each texture
 * `userData.source`, a digest of its image's encoded bytes, or of the URL of an image file, which identifies the
 * image alike in every engine, where decoded pixels may differ.
 */
export function requireTextures(parser: GLTFParser): GLTFLoaderPlugin {
  const failures: Error[] = []
  const original = parser.loadTextureImage.bind(parser)
  parser.loadTextureImage = async (textureIndex, sourceIndex, loader) => {
    const texture = await original(textureIndex, sourceIndex, loader)
    if (!texture) failures.push(new Error(`ModelLoader: failed to load texture ${textureIndex} (image ${sourceIndex})`))
    else texture.userData.source = await source(parser, sourceIndex)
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

/** The digest of image `index`'s bytes, or of its file's URL, which the cache plugin records as an input. */
async function source(parser: GLTFParser, index: number): Promise<string> {
  const { uri, bufferView } = definition(parser, 'images', index)
  if (bufferView !== undefined) return digest(await parser.getDependency('bufferView', bufferView))
  if (uri === undefined) throw new Error(`ModelLoader: image ${index} has neither a uri nor a bufferView`)
  return digest(new TextEncoder().encode(LoaderUtils.resolveURL(uri, parser.options.path)))
}

/** A buffer or image of the glTF JSON, the fields that locate its data checked, since the file is external input. */
export function definition(parser: GLTFParser, kind: 'buffers' | 'images', index: number) {
  const fields = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? { ...value } : {})
  const list = fields(parser.json)[kind]
  const { uri, bufferView, mimeType } = fields(Array.isArray(list) ? list[index] : undefined)
  if (uri !== undefined && typeof uri !== 'string') throw new Error(`ModelLoader: ${kind}[${index}].uri must be a string`)
  if (bufferView !== undefined && typeof bufferView !== 'number') throw new Error(`ModelLoader: ${kind}[${index}].bufferView must be a number`)
  return { uri, bufferView, mimeType: typeof mimeType === 'string' ? mimeType : undefined }
}
