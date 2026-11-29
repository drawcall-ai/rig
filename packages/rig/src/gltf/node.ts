import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { DataTexture, LoaderUtils, type LoadingManager } from 'three'
import { publicURL } from '@drawcall/cache'
import type { GLTF, GLTFParser } from 'three/addons/loaders/GLTFLoader.js'
import { ModelLoader as BaseLoader } from './loader.js'

/** Reads `file:` URLs, remote URLs and public files without browser globals. */
export class ModelLoader extends BaseLoader {
  constructor(manager?: LoadingManager) {
    super(manager)
    this.register((parser) => resources(parser, this.withCredentials))
  }

  override load(url: string, onLoad: (gltf: GLTF) => void, onProgress?: (event: ProgressEvent) => void, onError?: (error: unknown) => void): void {
    // As GLTFLoader does: the manager modifies the requested URL, while resources resolve against the unmodified one.
    const location = this.manager.resolveURL(this.path + url)
    const base = this.resourcePath || (this.path ? LoaderUtils.resolveURL(LoaderUtils.extractUrlBase(url), this.path) : LoaderUtils.extractUrlBase(url))
    track(this.manager, location, async () => {
      const data = await read(location, this.requestHeader, this.withCredentials)
      onProgress?.(new ReadProgress(data.byteLength))
      return this.parseAsync(data, base)
    }).then(onLoad, onError ?? console.error)
  }
}

/**
 * A path such as `/models/fox.glb` or `models/fox.glb` names a file below publicDir, as a page at the app's root
 * requests it; an absolute Windows path names that file.
 */
function fetchable(location: string): URL {
  if (isAbsolute(location) && !location.startsWith('/')) return pathToFileURL(location)
  if (/^[a-z][a-z\d+.-]*:/i.test(location)) return new URL(location)
  return new URL(publicURL(location.startsWith('/') ? location : `/${location}`))
}

async function read(location: string, headers: Record<string, string>, credentials: boolean): Promise<ArrayBuffer> {
  const url = fetchable(location)
  if (url.protocol === 'file:') {
    const data = await readFile(url)
    return Uint8Array.from(data).buffer
  }
  const response = await fetch(url, { headers, credentials: credentials ? 'include' : 'same-origin' })
  if (!response.ok) throw new Error(`ModelLoader: ${response.status} ${response.statusText} loading ${location}`)
  return response.arrayBuffer()
}

/** The parts of the glTF JSON (see the glTF 2.0 schema) that name external resources. */
interface Resources {
  buffers?: { uri?: string }[]
  images?: { uri?: string; bufferView?: number; mimeType?: string }[]
}

function resources(parser: GLTFParser, credentials: boolean): { name: string } {
  const json: Resources = parser.json
  const original = parser.loadBuffer.bind(parser)
  parser.loadBuffer = (index) => {
    const uri = json.buffers?.[index]?.uri
    return uri === undefined ? original(index) : readResource(parser, uri, credentials)
  }
  const cache = new Map<number, Promise<DataTexture>>()
  parser.loadImageSource = (index) => {
    let pending = cache.get(index)
    if (!pending) {
      pending = image(parser, json.images?.[index] ?? {}, index, credentials)
      cache.set(index, pending)
    }
    return pending.then((texture) => texture.clone())
  }
  return { name: 'rig_node_resources' }
}

function readResource(parser: GLTFParser, uri: string, credentials: boolean): Promise<ArrayBuffer> {
  const manager: LoadingManager = parser.options.manager
  const location = manager.resolveURL(LoaderUtils.resolveURL(uri, parser.options.path))
  return track(manager, location, () => read(location, parser.options.requestHeader, credentials))
}

/** Reports the work on `location` to the loading manager, as three's loaders do. */
async function track<T>(manager: LoadingManager, location: string, work: () => Promise<T>): Promise<T> {
  manager.itemStart(location)
  try {
    return await work()
  } catch (error) {
    manager.itemError(location)
    throw error
  } finally {
    manager.itemEnd(location)
  }
}

async function image(parser: GLTFParser, source: NonNullable<Resources['images']>[number], index: number, credentials: boolean): Promise<DataTexture> {
  let data: ArrayBuffer
  if (source.bufferView !== undefined) data = await parser.getDependency('bufferView', source.bufferView)
  else if (source.uri !== undefined) data = await readResource(parser, source.uri, credentials)
  else throw new Error(`ModelLoader: image ${index} has neither a uri nor a bufferView`)
  const decoded = await loadImage(Buffer.from(data))
  const context = createCanvas(decoded.width, decoded.height).getContext('2d')
  context.drawImage(decoded, 0, 0)
  const texture = new DataTexture(context.getImageData(0, 0, decoded.width, decoded.height).data, decoded.width, decoded.height)
  texture.userData.mimeType = source.mimeType
  texture.needsUpdate = true
  return texture
}

class ReadProgress extends Event implements ProgressEvent {
  readonly lengthComputable = true
  readonly loaded: number
  readonly total: number

  constructor(size: number) {
    super('progress')
    this.loaded = size
    this.total = size
  }
}
