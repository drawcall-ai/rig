import * as THREE from 'three'
import { Twist } from './skin/twist.js'

/**
 * Temporarily display skin weights with unlit vertex colors. Omit `bone` to show each vertex's
 * strongest bone, or name a bone for its blue-to-red heatmap. Returns a function that restores
 * the original materials and vertex colors and disposes the diagnostic materials.
 * Apply only to skinned meshes owned by this asset, and restore before exporting it.
 */
export function weights(object: THREE.Object3D, bone?: string): () => void {
  const meshes: THREE.SkinnedMesh[] = []
  object.traverse((node) => {
    if (node instanceof THREE.SkinnedMesh) meshes.push(node)
  })
  if (meshes.length === 0) throw new Error('weights() needs a skinned model')
  const palette = [...new Set(meshes.flatMap((mesh) => mesh.skeleton.bones.filter((entry) => !(entry instanceof Twist))))]
  const selected = bone === undefined ? undefined : palette.find((entry) => entry.name === bone)
  if (bone !== undefined && !selected) throw new Error(`weights names unknown bone "${bone}"`)

  const undo = meshes.map((mesh) => {
    const originalGeometry = mesh.geometry
    const geometry = originalGeometry.clone()
    const originalMaterial = mesh.material
    const ids = geometry.getAttribute('skinIndex')
    const values = geometry.getAttribute('skinWeight')
    const colors = new Float32Array(ids.count * 3)
    const controls = mesh.skeleton.bones.map((entry) => entry instanceof Twist && entry.parent instanceof THREE.Bone ? entry.parent : entry)
    const totals = new Map<THREE.Bone, number>()
    const color = new THREE.Color()
    for (let vertex = 0; vertex < ids.count; vertex++) {
      totals.clear()
      for (let slot = 0; slot < 4; slot++) {
        const control = controls[ids.getComponent(vertex, slot)]
        totals.set(control, (totals.get(control) ?? 0) + values.getComponent(vertex, slot))
      }
      if (selected) {
        const value = totals.get(selected) ?? 0
        color.setHSL(0.66 * (1 - value), 0.9, value > 0 ? 0.5 : 0.18)
      } else {
        let strongest = -1
        for (const [control, value] of totals) {
          if (value <= strongest) continue
          strongest = value
          color.setHSL((palette.indexOf(control) * 0.618034) % 1, 1, 0.3 + 0.3 * value)
        }
      }
      color.toArray(colors, vertex * 3)
    }
    const material = new THREE.MeshBasicMaterial({ vertexColors: true })
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    mesh.geometry = geometry
    mesh.material = material
    return () => {
      mesh.material = originalMaterial
      mesh.geometry = originalGeometry
      geometry.dispose()
      material.dispose()
    }
  })
  let restored = false
  return () => {
    if (restored) return
    restored = true
    for (const restore of undo) restore()
  }
}
