/**
 * registry.ts — tiny module-level registry that bridges the React/r3f
 * viewport with the imperative StudioAPI (and vice versa).
 *
 * It stores:
 *  - object id -> live THREE.Object3D (for gizmos, selection, API calls)
 *  - viewport handles (renderer, camera, orbit controls) for setCamera/screenshot
 */

import type * as THREE from 'three'

class ObjectRegistry {
  private map = new Map<string, THREE.Object3D>()
  private listeners = new Set<() => void>()

  register(id: string, obj: THREE.Object3D) {
    this.map.set(id, obj)
    this.notify()
  }

  unregister(id: string, obj?: THREE.Object3D) {
    if (!obj || this.map.get(id) === obj) {
      this.map.delete(id)
      this.notify()
    }
  }

  get(id: string | null | undefined): THREE.Object3D | null {
    if (!id) return null
    return this.map.get(id) ?? null
  }

  has(id: string) {
    return this.map.has(id)
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Notify subscribers that the registry changed (e.g. async glTF ready). */
  notify() {
    for (const fn of this.listeners) fn()
  }

  /** @deprecated alias kept for call sites that used the old name */
  notifyPublic() {
    this.notify()
  }
}

export const registry = new ObjectRegistry()

/** Live viewport handles filled in by <Viewport>. */
export const viewport = {
  gl: null as THREE.WebGLRenderer | null,
  camera: null as THREE.PerspectiveCamera | null,
  controls: null as { target: THREE.Vector3; update: () => void } | null,
  /** Resolved once the canvas has rendered its first frame. */
  booted: false,
}
