---
name: rig
description: Rig glTF/GLB models and procedural three.js objects for animation with @drawcall/rig, as a cached rig load in a Vite app's source, including faces driven by ARKit blendshapes (eyes, teeth, tongue). Use when asked to rig, skin, add a skeleton or armature, make a mesh animatable, or add facial rigging or blendshapes. Not for modeling or animating an already suitable rig.
---

# Rigging a model

Deliver a literal `new CachedRigLoader().loadAsync({ ... })` in the app's source, holding the serialized skeleton and an inline function that creates the model, together with the model files it loads. Rig computes the weights; the cache plugin computes them during development and builds so browsers only read them.

```sh
npm install @drawcall/rig three @drawcall/cache
```

## Inspect before defining joints

Load the model with rig's `ModelLoader`, which reads in Node as in browsers, and measure it in a Node script or in the running app. Render views with [vitexec](https://github.com/drawcall-ai/vitexec/blob/main/packages/vitexec/skills/vitexec/SKILL.md) scripts in the app's page: a script imports what it inspects, and any helper of its own, by root path, such as `import { character } from '/src/character.ts'`, since a relative import does not resolve, and renders it with its own renderer and cameras before taking the screenshot. Use orthographic side, front, and top views to identify anatomy and facing direction. Focus on small articulated regions before choosing their controls; full-body views can hide fingers or wing rays.

The creature's own left is `up × forward`: facing +z, left is +x; facing +x, left is -z. Naming sides from the camera's left silently swaps the rig.

Generated models often arrive at an arbitrary size and facing, with a million triangles or more: check bounds and triangle count first, and bake any size, facing or simplification the app needs into the geometry the load creates, since the skeleton is measured on that geometry. Use `THREE.Box3` for bounds, `pieces()` for connected geometry, and batched `section()` samples for interior limb coordinates. When sections merge a feature with its surroundings, use `pick()` sweeps across it: thickness peaks help distinguish wing rods from membranes. Batch nearby samples rather than voxelizing per point. When samples miss a supposed rod, sweep nearby positions before guessing depth or raising resolution. Mirror joint positions only after checking the opposite side; posed models can have different curves and depth.

## Author the load

```ts
// src/character.ts — coordinates below illustrate the pattern; measure your model.
import { CachedRigLoader } from '@drawcall/rig'

export const character = () => new CachedRigLoader().loadAsync({
  object: async () => {
    const { ModelLoader } = await import('@drawcall/rig')
    return (await new ModelLoader().loadAsync('models/character.glb')).scene
  },
  skeleton: [
    { name: 'Hips', position: [0, 0.9, 0] },
    { name: 'Spine', parent: 'Hips', position: [0, 1.1, 0] },
    { name: 'Head', parent: 'Spine', position: [0, 1.5, 0] },
    { name: 'Head_End', parent: 'Head', position: [0, 1.7, 0] },
    // Add all measured limb chains, each with an end joint.
  ],
  resolution: 128,
})
```

`rig.object` is the created model, its meshes bound to the new skeleton; add it to the scene and call `rig.dispose()` when removing it. Each load creates and rigs a fresh object, so iterating on the skeleton always starts from the original model rather than compounding the previous result's deformation. The `object` function must build the model itself, since the cache plugin runs it in Node: an object assembled from app state at runtime cannot be rigged.

Add the `cache()` plugin from `@drawcall/cache/vite`, which computes the weights and face rig of each load in the app's source in Node during development and builds. Browsers require warmed outputs. Write one literal load per model, as above: the skeleton, resolution and mask as JSON, and the `object` function inline, importing what it uses dynamically. Results are keyed by the geometry the function creates, the skeleton, the resolution, the mask and, for a face, the landmarks and the face mesh's maps and normal maps, so changing the function without changing those keeps them. The face rig identifies a map's image by the file `ModelLoader` read it from, or a `DataTexture` by its pixels, and refuses other images on the face mesh, such as one a browser decoded. Give `ModelLoader` the model's path below `public/` without a leading slash, which also resolves under a Vite `base` for pages at the app's root. Vite applies its base to cache requests automatically. Follow the installed cache skill at `node_modules/@drawcall/cache/skills/cache/SKILL.md` for the plugin and deployment. Outside Vite, the same load in a Node script computes and saves weights and the face rig directly.

Skinning reads joints and mesh in world space. Return the model untransformed at the origin and place `rig.object` after loading: a model moved first no longer matches a skeleton measured with the model at the origin.

## Choose a skeleton the solver can use

For smooth deformation, a segment runs from its joint to its first child. List the continuation child before branches (Hips → Spine before legs). End each deforming chain with a tip joint: a hand without a child has no segment to attract smooth weights. That last segment turns as one piece, while earlier ones spread twist along their length, so a forearm needs a hand segment after it to twist smoothly.

For smooth weighting, place joints inside the solid, centered in limb cross-sections; rigid pivots can sit in gaps between components. All serialized positions use the same model coordinate system, including children; do not subtract parent positions. Name a humanoid's bones for what will drive them: a runtime that animates the skeleton may require its own names, as @drawcall/animate does for humanoids (see its [animate skill](https://github.com/drawcall-ai/animate/blob/main/packages/animate/skills/animate/SKILL.md)), while Mixamo names (`Hips`, `Spine`, `LeftArm`, …) suit retargeting Mixamo clips. Newly generated bones do not make source animation clips compatible. Other creatures benefit from clear anatomical names.

Choose controls from intended movement and visible anatomy, rather than connectivity or material. One connected metal hand can span the wrist, palm, and fingers; treating it as one rigid piece loses those articulations. Preserve useful controls when balancing warning count against iteration speed.

Use `pieces` assignments for rigid components such as eyes, armor, and props, pinned to the joint that moves them. Fully rigid assemblies can assign every piece and avoid the voxel solve. Components spanning articulations need deforming segments. A short torso bone can hold a fused jacket or belly away from a moving limb.

Clothing that should move apart from the limbs inside it, such as a long skirt the legs would stretch between them, needs chains of its own. Hang several chains from the bone the garment follows, such as the hips, placed inside the garment's solid around it so their weights blend; give each chain's first bone a `mask` name, and paint the vertices those chains move with the load's `mask` strokes, in the same coordinates as the joints. Painted vertices take weight only from the chains and the bone they hang from, and the rest of the model ignores the chains. Paint the garment with hard strokes, which cut the mesh where garment and body part, such as a hem fused to boots, and blend with a separate soft stroke only where they stay joined, such as a waist: a soft edge surrounds its whole stroke and would blend the hem into the boots too. Erase each limb with its own stroke, no wider than the limb and not touching another's: a wider one hands the garment around it back to the limbs, and touching ones join the limbs through the erased space. Keep a floor that closes a garment underneath: the solve needs it solid, and its stretch between the legs shows only from below. Animation clips do not move the chains, so each frame swing each chain out just far enough to keep the knees and boots inside; blending the thighs' rotations leaves the front and back chains hanging in a stride. Check strides, side steps and raised knees from the side and back.

A joint separates the parent's weight region from the child's. If a shoulder cap stays behind when the arm rises, moving the arm joint toward the body can bring that region onto the arm's segment. On curved anatomy, interior endpoints can still put a straight segment outside the solid; follow measured curvature with intermediate joints before increasing resolution. More bones alone do not improve the result: a segment needs enough geometry and voxel resolution to influence it.

On a connected head, the neck's weights reach into the jaw and lips, so the face lags as the head turns, which weight paint barely shows. Give a humanoid's head a small `falloff`, just low enough that the chin and lips follow its joint exactly; the skin under the jaw should still blend, since the throat bends there.

## Rig a face

A load with `face: { head, landmarks }` rigs the face before skinning: it opens the mouth into a cavity, puts eyeballs in sockets, adds teeth and a tongue, and bakes the ARKit blendshapes. You place surface landmarks; their doc comments on `FaceLandmarks` say where each goes. It suits a face whose eyes are painted on closed skin and whose lips meet, on one mesh without morph targets. The face may come already skinned, as auto-rigged models do; place the landmarks on it as its bones currently pose it, which is what the load measures. A head with eye holes or separate eyeball meshes is not supported; say so rather than forcing it. A `pieces` assignment cannot share the face's mesh, which the face rig rebuilds, so split hair or a prop fused into it into a mesh of its own in `object`. The skeleton needs the head bone named in `head`, containing the skull; for a face alone a chain such as `Spine → Neck → Head → HeadTop_End` is enough, though it weights the whole body to that chain.

Place landmarks from evidence, not from proportions. Render an orthographic front view of the head at a size where an eye spans dozens of pixels, read where features sit in the coordinates the skeleton uses, then take each point's depth from a `THREE.Raycaster` cast along the face's backward direction onto the face mesh: the first hit is the visible skin. On a dense mesh, raycast a copy holding only the head's triangles; a full scan takes minutes. `pick()` measures in voxels, millimeters too coarse for an eye a centimeter wide. Eyes are easiest to place on the texture, so render with original materials. The mouth corners follow the painted lips, the heights of the mouth's midline its shape; the `FaceLandmarks` docs say how. Draw the placed points as small markers over front and side views and correct any that float off the skin or sit on the wrong feature: a mouth corner placed on the cheek or a lid point on the brow distorts every shape around it.

```ts
// in the load, next to skeleton and resolution — illustrative values for a head facing +x
face: {
  head: 'Head',
  landmarks: {
    eyeInnerLeft: [0.048, 0.42, -0.0106], eyeInnerRight: [0.048, 0.42, 0.0106],
    // ...every landmark of FaceLandmarks
    hairline: [0.055, 0.4335, 0],
  },
},
```

Check `rig.face.deviation` first and re-place any landmark it flags, then check the shapes themselves on a close-up, mesh-only render: set one shape at a time to 1 on every mesh whose `morphTargetDictionary` has it and compare it with the neutral face. Check at least `jawOpen`, `mouthSmileLeft`, `mouthFunnel`, `eyeBlinkLeft`, `browInnerUp` and `noseSneerLeft`. Judge `jawOpen` and `tongueOut` at about 0.4, the jaw as speech opens it; at 1 the opening is wide and the lower lip thin by design.

At rest the lips should meet with no gap or seam, and the eyes should look forward with the lids just over the iris. `jawOpen` should open the mouth cleanly onto teeth and tongue, `eyeBlink` should close the lids fully, the forehead should ease into the hairline without a crease, and nothing well above it should move. A torn mouth corner or a lid that misses the eyeball points to the corresponding landmarks, and white showing above the iris at rest, staring, means `lidUpper` is too high; in a narrow opening the iris may nearly fill it. On `jawOpen` the lower teeth should sit just behind the lower lip, which drops with the jaw in a smooth curve. `lowerLip` and `chin` are forgiving: place them as their doc comments say rather than tuning them by millimeters. Paint that disagrees with the shape, such as a lip shadow painted below the lower lip or a lash band, stays on the skin as it moves, which no landmark fixes.

For teeth, a tongue or eyes that match a stylized character, pass `parts`, an inline function written like `object`; the doc comment on `FaceOptions.parts` gives the node names, units and orientation they need, which is glTF's own. Eyeballs fill each socket while their iris keeps a human size, since a larger one makes a face stare, so an iris that looks small on big eyes is intended. Changing parts keeps the cached face rig and recomputes only the weights. Teeth showing through the closed lips, or eyeballs through the lids, mean the parts are bigger than the convention's mouth or unit eyeball.

```ts
parts: async () => {
  const { ModelLoader } = await import('@drawcall/rig')
  return (await new ModelLoader().loadAsync('models/face-parts.glb')).scene
},
```

To animate the face, use any ARKit-compatible driver (Live Link Face, MediaPipe, Audio2Face or hand-set values); for bone-based gaze, see `FACE_BONES`.

## Iterate from evidence

Read the report alongside rendered deformations; neither alone proves quality. Begin at a moderate resolution and time the solve. Fix misplaced segments before increasing resolution; raise it when thin anatomy or touching parts remain unresolved. Doubling resolution costs about eight times the voxel work.

Use warnings to choose the next measurement or motion check. A suggested joint position is a candidate: confirm it stays inside the intended anatomy and rerun the bend. A control with no dominant vertices can still move weighted children; test that motion before shortening its chain or deleting it. Tiny deforming segments may need higher resolution or fewer, longer segments. Cross-weighting between separate fingers can drag a neighbor, while blending across a wing membrane can be necessary. Inspect individual bends to distinguish them; a lower warning count alone is not improvement.

Keep diagnostics in temporary vitexec scripts rather than in the app, so the app keeps the bind pose and original materials. Use rig's `pose()` for reproducible bends, `weights()` for weight paint, and native `THREE.SkeletonHelper` for the bone overlay. In a script that loaded `rig` and rendered it in its own `scene`, this shows bone ownership and joints together:

```ts
pose(rig.object, { rotations: { Head: [0.6, 0, 0] } })
const restore = weights(rig.object)
const helper = new THREE.SkeletonHelper(rig.object)
for (const material of [helper.material].flat()) material.depthTest = false
helper.renderOrder = 1
scene.add(helper)
```

Import `pose` and `weights` from `@drawcall/rig`. To isolate a joint's influence, replace the paint call with `weights(rig.object, 'Head')`; call `restore()` to return to the original materials.

Check each articulated region by rotating its own joint about 45° and confirming the intended geometry moves. Include small controls such as wrists, fingers, feet, and wing rays; a full-body pose can hide an ineffective joint. Use ownership paint to find competing regions, then a selected-bone heatmap to inspect the suspect influence. Judge the actual deformation in original-material, mesh-only views: overlays and paint can hide collapse or dragging. Also inspect a natural pose from several sides. Targets can avoid guessing bend signs.

Inspect the screenshots, adjust the skeleton in the load, and check again. When delivering a GLB, export `rig.object` in its bind pose with three's `GLTFExporter`, then reload the file and check its bind pose, original materials, and a representative joint bend. Check a twisted limb in the reloaded file too, since standalone GLB playback lacks the runtime twist correction. Deliver the load with its model files and disclose remaining deformation limits.
