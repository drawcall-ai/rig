import { Mesh, Line, Points, SkinnedMesh, Texture, type Object3D } from 'three'

export type Owned = Set<{ dispose(): void }>

/** Adds the geometries, materials, textures and skeletons under `scene` to `owned`. */
export function collect(scene: Object3D, owned: Owned): Owned {
  scene.traverse((object) => {
    if (object instanceof SkinnedMesh) owned.add(object.skeleton)
    if (!(object instanceof Mesh || object instanceof Line || object instanceof Points)) return
    owned.add(object.geometry)
    for (const material of [object.material].flat()) {
      owned.add(material)
      for (const value of Object.values(material)) if (value instanceof Texture) owned.add(value)
    }
  })
  return owned
}

/** Disposes and forgets everything owned, so a second call does nothing. */
export function dispose(owned: Owned): void {
  for (const resource of owned) resource.dispose()
  owned.clear()
}
