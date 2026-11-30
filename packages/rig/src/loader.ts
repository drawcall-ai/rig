import { Mesh, type Object3D, type Skeleton } from 'three'
import { boneTree } from './bone.js'
import { bind } from './skin/bind.js'
import { cachedWeights } from './skin/cache.js'
import { digestModel } from './digest.js'
import type { SkeletonBone } from './skin/skeleton.js'
import type { SkinReport } from './skin/weights.js'
import { collect, dispose } from './resources.js'
import { checkResolution } from './measure/voxelize.js'
import { checkFaceBones, type FaceOptions, type FaceResult } from './face/contract.js'
import { checkLandmarks } from './face/landmarks.js'

export interface RigRequest {
  /**
   * Creates the model to rig, a container such as a glTF scene, unscaled at the origin. Write it inline in the load:
   * the cache plugin warms it from its source in Node, so it may use only globals, its own declarations and what it imports
   * dynamically.
   */
  object: () => Object3D | Promise<Object3D>
  /**
   * Serialized bones in world space. List children in segment order: the first child ends its parent's segment. Pieces
   * index pieces() of the model as `object` creates it, also when `face` adds meshes.
   */
  skeleton: readonly SkeletonBone[]
  /** Voxels along the longest model axis. */
  resolution?: number
  /**
   * Rigs the face before skinning: moves the face's moving triangles into a `Face` mesh with the morph targets
   * (FaceResult.shapes), lines the mouth and eye sockets with a `Cavity` mesh, adds `EyeLeft`, `EyeRight`, `TeethUpper`,
   * `TeethLower` and `Tongue` meshes, and adds the eye and teeth bones (FACE_BONES) under `head`, which needs a child
   * ending its segment. Like every skinned mesh of the result, these sit directly under the object, beside the face mesh.
   */
  face?: FaceOptions
}

export interface RigResult {
  /** The created object, its meshes replaced by skinned meshes bound to the new skeleton. */
  object: Object3D
  skeleton: Skeleton
  report: SkinReport
  /** The face rig's shapes and landmark deviations, when the request has `face`; its bones (FACE_BONES) are in `skeleton`. */
  face?: FaceResult
  /** Releases the created object's GPU resources and the rig's. Safe to call more than once. */
  dispose(): void
}

export interface CacheOptions {
  /** The URL browsers read cached rigs from, including any Vite base, such as `/app/_cache/`. Defaults to `/_cache/`. */
  cachePath?: string
}

/**
 * Creates a model and rigs it, reusing the cached face rig for unchanged geometry and face options, and cached weights for
 * unchanged rigged geometry, skeleton and resolution. The cache plugin warms each literal
 * `new CachedRigLoader().loadAsync({ ... })` in Node, so browsers read both and run neither the face rigging nor the solver.
 */
export class CachedRigLoader {
  constructor(private readonly options: CacheOptions = {}) {}

  async loadAsync({ object: create, skeleton, resolution = 128, face: faceOptions }: RigRequest): Promise<RigResult> {
    checkResolution(resolution, 'new CachedRigLoader().loadAsync({ ..., resolution: 128 })')
    // validates the requested skeleton before the costly create; a face rig binds its own tree, with the face bones
    const tree = boneTree(skeleton)
    if (faceOptions) {
      checkFaceBones(skeleton, faceOptions.head)
      checkLandmarks(faceOptions.landmarks)
    }
    const object = await create()
    if (object instanceof Mesh) throw new Error('CachedRigLoader object() returned a Mesh; return a container such as a Group or Scene holding it')
    // Bound meshes replace the source meshes, whose geometry is owned as well
    const owned = collect(object, new Set())
    try {
      // the model as created, before the face rig unskins it into poses each engine rounds its own way
      const model = await digestModel(object)
      // Loaded only for requests with a face, so body-only apps never load or fetch face code or its motion table.
      // Bundlers may still copy the motion table into a body-only build's assets, which nothing then requests.
      const rigged = faceOptions && await (await import('./face/cache.js')).cachedFace(object, skeleton, faceOptions, model, this.options.cachePath)
      collect(object, owned)
      const solve = cachedWeights(this.options.cachePath, rigged?.geometry ?? model, rigged?.pieces)
      const { report, skeleton: bound } = await bind(object, rigged?.root ?? tree, resolution, solve)
      collect(object, owned)
      return { object, skeleton: bound, report, face: rigged?.face, dispose: () => dispose(owned) }
    } catch (error) {
      dispose(collect(object, owned))
      throw error
    }
  }
}
