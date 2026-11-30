/** Reading and repainting the face material's map and normal map, which the face rig paints over around the eyes. Runs without a DOM. */

import * as THREE from 'three'

export interface Pixels { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }

/** A repainted rectangle of a texture's pixels, rows from the image's top as canvas image data holds them. */
export interface Paint extends Pixels { x: number; y: number }

/** A copy of a texture's RGBA pixels: a DataTexture's own 8-bit data, or a browser image drawn to a canvas. */
export function pixels({ image }: THREE.Texture): Pixels {
  if (rgba(image)) return { data: Uint8ClampedArray.from(image.data), width: image.width, height: image.height }
  if (!drawable(image)) throw new Error('face: cannot read the face texture\'s pixels: it is neither 8-bit RGBA nor a browser image')
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d')
  if (!context) throw new Error('face: no 2D canvas to read the face texture')
  context.drawImage(image, 0, 0)
  return { data: context.getImageData(0, 0, image.width, image.height).data, width: image.width, height: image.height }
}

/** Whether pixels() can read `texture`. */
export function readable({ image }: THREE.Texture): boolean {
  return rgba(image) || drawable(image)
}

/**
 * `map`'s pixels with `paint` laid over them, in a new DataTexture sampled and uv-transformed like `map`. Texture.copy
 * also takes `map`'s image and mipmaps, which belong to the old pixels, so the new ones are put back.
 */
export function repainted(map: THREE.Texture, paint: readonly Paint[]): THREE.Texture {
  const image = pixels(map)
  for (const patch of paint) for (let row = 0; row < patch.height; row++) {
    image.data.set(patch.data.subarray(row * patch.width * 4, (row + 1) * patch.width * 4), ((patch.y + row) * image.width + patch.x) * 4)
  }
  const out: THREE.Texture = new THREE.DataTexture(image.data, image.width, image.height)
  const { source } = out
  out.copy(map)
  out.source = source
  out.mipmaps = []
  out.generateMipmaps = true
  out.needsUpdate = true
  return out
}

function rgba(image: unknown): image is { data: Uint8Array | Uint8ClampedArray; width: number; height: number } {
  if (typeof image !== 'object' || image === null || !('data' in image) || !('width' in image) || !('height' in image)) return false
  const { data, width, height } = image
  return (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && typeof width === 'number' && typeof height === 'number' && data.length === width * height * 4
}

function drawable(image: unknown): image is ImageBitmap | HTMLImageElement | HTMLCanvasElement {
  return typeof OffscreenCanvas !== 'undefined' && (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap
    || typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement
    || typeof HTMLCanvasElement !== 'undefined' && image instanceof HTMLCanvasElement)
}
