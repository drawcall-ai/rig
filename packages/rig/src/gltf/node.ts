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
    void track(this.manager, location, async () => {
      const data = await read(location, this.requestHeader, this.withCredentials)
      onProgress?.(new ReadProgress(data.byteLength))
      return this.parseAsync(data, base)
    }, onLoad, onError ?? console.error)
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

/** A buffer or image of the glTF JSON, the fields that locate its data checked, since the file is external input. */
function definition(parser: GLTFParser, kind: 'buffers' | 'images', index: number) {
  const fields = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? { ...value } : {})
  const list = fields(parser.json)[kind]
  const { uri, bufferView, mimeType } = fields(Array.isArray(list) ? list[index] : undefined)
  if (uri !== undefined && typeof uri !== 'string') throw new Error(`ModelLoader: ${kind}[${index}].uri must be a string`)
  if (bufferView !== undefined && typeof bufferView !== 'number') throw new Error(`ModelLoader: ${kind}[${index}].bufferView must be a number`)
  return { uri, bufferView, mimeType: typeof mimeType === 'string' ? mimeType : undefined }
}

function resources(parser: GLTFParser, credentials: boolean): { name: string } {
  const original = parser.loadBuffer.bind(parser)
  parser.loadBuffer = (index) => {
    const { uri } = definition(parser, 'buffers', index)
    return uri === undefined ? original(index) : readResource(parser, uri, credentials)
  }
  const cache = new Map<number, Promise<DataTexture>>()
  parser.loadImageSource = (index) => {
    let pending = cache.get(index)
    if (!pending) {
      pending = image(parser, index, credentials)
      cache.set(index, pending)
    }
    return pending.then((texture) => texture.clone())
  }
  return { name: 'rig_node_resources' }
}

function readResource(parser: GLTFParser, uri: string, credentials: boolean): Promise<ArrayBuffer> {
  const manager: LoadingManager = parser.options.manager
  const location = manager.resolveURL(LoaderUtils.resolveURL(uri, parser.options.path))
  return new Promise((resolve, reject) => void track(manager, location, () => read(location, parser.options.requestHeader, credentials), resolve, reject))
}

/**
 * Reports the work on `location` to the loading manager as three's loaders do: the callbacks run before itemEnd, so
 * they precede the manager's onLoad.
 */
async function track<T>(manager: LoadingManager, location: string, work: () => Promise<T>, onLoad: (result: T) => void, onError: (error: unknown) => void): Promise<void> {
  manager.itemStart(location)
  try {
    await work().then(onLoad, (error: unknown) => {
      manager.itemError(location)
      onError(error)
    })
  } finally {
    manager.itemEnd(location)
  }
}

async function image(parser: GLTFParser, index: number, credentials: boolean): Promise<DataTexture> {
  const source = definition(parser, 'images', index)
  let data: unknown
  if (source.bufferView !== undefined) data = await parser.getDependency('bufferView', source.bufferView)
  else if (source.uri !== undefined) data = await readResource(parser, source.uri, credentials)
  if (!(data instanceof ArrayBuffer)) throw new Error(`ModelLoader: image ${index} has neither a uri nor a binary bufferView`)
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
