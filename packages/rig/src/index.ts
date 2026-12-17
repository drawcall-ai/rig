/** Three.js rigging runtime for glTF assets and procedural scenes. */
// Functions, classes and constants, plus the types of data users hand between their own code.
export { CachedRigLoader, type RigResult } from './loader.js'
export { ModelLoader } from '#model'
export type { SkeletonBone } from './skin/skeleton.js'
export { pieces } from './measure/pieces.js'
export { section } from './measure/section.js'
export { pick } from './measure/pick.js'
export { pose } from './pose.js'
export { weights } from './weights.js'
export type { FaceLandmarks } from './face/landmarks.js'
export { FACE_BONES, LOOK, type FaceOptions, type FaceResult } from './face/contract.js'
