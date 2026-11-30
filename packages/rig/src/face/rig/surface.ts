/** A triangle mesh being refined and cut: positions in reference space, the other vertex attributes carried along. */

import * as THREE from 'three'
import { weld } from '../../measure/topology.js'

/** Where cutting opened the surface, by vertex: what the shapes read of the cuts. */
export interface Openings {
  mouth: {
    /** Slit vertices from corner to corner: upper and lower copies, sharing the two corner ends. */
    upper: number[]
    lower: number[]
    /** First cavity vertex; later vertices belong to the cavity and the eye sockets. */
    cavityStart: number
  }
  /** Rim vertices of each eye opening in loop order, left then right. */
  rims: number[][]
}

export class Surface {
  /** Reference-space positions. */
  positions: number[]
  /** Every other vertex attribute, interpolated across cuts. */
  attributes: Map<string, { itemSize: number; data: number[] }>
  /** Topological vertex id: equal for one surface point split by seams, distinct across cuts. */
  topo: number[]
  triangles: number[]
  /** Material index per triangle. */
  materials: number[]
  private nextTopo: number

  /** `toReference` takes the geometry's own coordinates to reference space. */
  constructor(geometry: THREE.BufferGeometry, toReference: THREE.Matrix4) {
    const { position, ...others } = geometry.attributes
    const v = new THREE.Vector3()
    this.positions = []
    for (let i = 0; i < position.count; i++) this.positions.push(...v.fromBufferAttribute(position, i).applyMatrix4(toReference).toArray())
    const read = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => Array.from({ length: a.count * a.itemSize }, (_, i) => a.getComponent(Math.floor(i / a.itemSize), i % a.itemSize))
    this.attributes = new Map(Object.entries(others).map(([name, a]) => [name, { itemSize: a.itemSize, data: read(a) }]))
    const index = geometry.getIndex()
    this.triangles = index ? Array.from(index.array) : Array.from({ length: position.count }, (_, i) => i)
    this.materials = new Array<number>(this.triangles.length / 3).fill(0)
    for (const group of geometry.groups) for (let t = group.start; t < group.start + group.count; t += 3) this.materials[t / 3] = group.materialIndex ?? 0
    this.topo = Array.from(weld(this.positions))
    this.nextTopo = position.count
  }

  get count(): number {
    return this.positions.length / 3
  }

  point(v: number): THREE.Vector3 {
    return new THREE.Vector3(this.positions[v * 3], this.positions[v * 3 + 1], this.positions[v * 3 + 2])
  }

  setPoint(v: number, p: THREE.Vector3): void {
    p.toArray(this.positions, v * 3)
  }

  newTopo(): number {
    return this.nextTopo++
  }

  /** A vertex between a and b at t, with topological id `topo`. */
  interpolate(a: number, b: number, t: number, topo: number): number {
    const p = this.point(a).lerp(this.point(b), t)
    this.positions.push(p.x, p.y, p.z)
    for (const { itemSize, data } of this.attributes.values()) {
      for (let k = 0; k < itemSize; k++) data.push(data[a * itemSize + k] + (data[b * itemSize + k] - data[a * itemSize + k]) * t)
    }
    this.topo.push(topo)
    return this.count - 1
  }

  /** The first hit of a ray along -x through (y, z) in reference space. */
  front(y: number, z: number): THREE.Intersection {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3))
    geometry.setIndex(this.triangles)
    const hit = new THREE.Raycaster(new THREE.Vector3(10, y, z), new THREE.Vector3(-1, 0, 0)).intersectObject(new THREE.Mesh(geometry), false)[0]
    // every ray the rig casts probes an eye
    if (!hit) throw new Error('face: found no skin in front of an eye; check that eyeInner, eyeOuter, lidUpper and lidLower of both sides lie on the face')
    return hit
  }

  /** The cut geometry in its own coordinates (`fromReference`), triangles grouped by material. */
  geometry(fromReference: THREE.Matrix4): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry()
    const p = new Float32Array(this.positions.length)
    for (let v = 0; v < this.count; v++) this.point(v).applyMatrix4(fromReference).toArray(p, v * 3)
    geometry.setAttribute('position', new THREE.BufferAttribute(p, 3))
    for (const [name, { itemSize, data }] of this.attributes) geometry.setAttribute(name, new THREE.BufferAttribute(Float32Array.from(data), itemSize))
    const index: number[] = []
    for (const t of [...this.materials.keys()].sort((a, b) => this.materials[a] - this.materials[b])) {
      const m = this.materials[t]
      if (geometry.groups.at(-1)?.materialIndex !== m) geometry.addGroup(index.length, 0, m)
      geometry.groups[geometry.groups.length - 1].count += 3
      index.push(this.triangles[t * 3], this.triangles[t * 3 + 1], this.triangles[t * 3 + 2])
    }
    geometry.setIndex(index)
    return geometry
  }
}
