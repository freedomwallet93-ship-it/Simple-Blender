/**
 * Character animation layer: preset models, clip retargeting (Mesh2Motion),
 * deterministic animation sequences and composed (upper/lower) clips.
 *
 * Everything here is time-driven and side-effect free per frame — `seek(t)`
 * produces the same pose for the same t no matter where the playhead came
 * from (render videos, contact sheets and the interactive timeline share it).
 */
import * as THREE from 'three'
import { AnimationAction, AnimationClip, AnimationMixer, LoopOnce, SkinnedMesh } from 'three'
import { ImportedAnimationRetargeter } from '../lib/processes/animations-listing/ImportedAnimationRetargeter'
import { ComposerClipBuilder } from '../composer/ComposerClipBuilder'
import type { ObjectConfig } from '../schema/sceneSchema'

/**
 * Resolve an app-relative asset path (`assets/human/model.glb`).
 * BASE_URL-aware for normal loads; headless `--inline` renders (about:blank
 * cannot fetch relative URLs) inject `window.__SBL_ASSET_URLS__` — a map of
 * these paths to data: URLs — via scripts/headless-render.mjs.
 */
function assetUrl(path: string): string {
  const overrides = (globalThis as { __SBL_ASSET_URLS__?: Record<string, string> }).__SBL_ASSET_URLS__
  const hit = overrides?.[path]
  if (hit) return hit
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
  return base.replace(/\/+$/, '') + '/' + path.replace(/^\/+/, '')
}

/** Where a preset's model and clip files live (bundled under public/assets/<preset>/). */
export function presetModelUrl(preset: string): string {
  return assetUrl(`assets/${preset}/model.glb`)
}

export function presetClipUrl(preset: string, clip: string): string {
  const key = clip.replace(/\.glb$/i, '')
  return assetUrl(`assets/${preset}/animations/${key}.glb`)
}

/** A sequence entry: plays `clip` between start..end on the master timeline. */
export interface SequenceEntry {
  clip: string
  start: number
  end: number
  speed?: number
  fadeIn?: number
  loop?: boolean
}

export interface SequencePlayer {
  seek(t: number): void
  dispose(): void
}

/**
 * Deterministic multi-clip player. All actions run paused; every seek writes
 * times/weights explicitly and flushes the mixer with a zero delta, so the
 * pose is a pure function of t.
 */
export function createSequencePlayer(
  root: THREE.Object3D,
  entries: SequenceEntry[],
  clips: AnimationClip[],
): SequencePlayer {
  const mixer = new AnimationMixer(root)
  const byName = new Map<string, AnimationClip>()
  for (const c of clips) byName.set(c.name, c)

  interface Slot {
    action: AnimationAction
    spec: SequenceEntry
    duration: number
  }
  const slots: Slot[] = []
  for (const spec of entries) {
    const clip =
      byName.get(spec.clip) ??
      clips.find((c) => c.name.toLowerCase() === spec.clip.toLowerCase()) ??
      null
    if (!clip) {
      console.warn(`animationSequence: clip "${spec.clip}" not found — skipped`)
      continue
    }
    const action = mixer.clipAction(clip)
    action.loop = spec.loop === false ? LoopOnce : THREE.LoopRepeat
    action.clampWhenFinished = true
    action.enabled = false
    action.setEffectiveWeight(0)
    action.play()
    action.paused = true
    slots.push({ action, spec, duration: Math.max(clip.duration, 1e-6) })
  }

  return {
    seek(t: number): void {
      // raw weights (fadeIn ramp, overlap allowed) then normalize if they sum > 1
      const weights: number[] = []
      let sum = 0
      for (const slot of slots) {
        const { start, end, fadeIn = 0 } = slot.spec
        let w = 0
        if (t >= start && t <= end) {
          w = fadeIn > 0 ? Math.min(1, (t - start) / fadeIn) : 1
        }
        weights.push(w)
        sum += w
      }
      if (sum > 1) for (let i = 0; i < weights.length; i++) weights[i] /= sum

      for (let i = 0; i < slots.length; i++) {
        const { action, spec, duration } = slots[i]
        const w = weights[i]
        if (w <= 0) {
          action.enabled = false
          action.setEffectiveWeight(0)
          continue
        }
        const speed = spec.speed && spec.speed > 0 ? spec.speed : 1
        let local = (t - spec.start) * speed
        if (spec.loop === false) local = Math.min(local, duration)
        else local = local % duration
        action.enabled = true
        action.setEffectiveWeight(w)
        action.time = local
      }
      // flush interpolation for the (paused) actions with their current times
      mixer.update(0)
    },
    dispose(): void {
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
    },
  }
}

function findSkinnedMesh(root: THREE.Object3D): SkinnedMesh | null {
  let found: SkinnedMesh | null = null
  root.traverse((o) => {
    if (found === null && (o as SkinnedMesh).isSkinnedMesh) found = o as SkinnedMesh
  })
  return found
}

/**
 * True when every transform track in `clip` names a bone the target skeleton
 * has. Foreign rigs (Mixamo-style names on a Mesh2Motion model) come back
 * false and get retargeted; already-compatible clips play as-is.
 */
function clipResolvesOnSkeleton(clip: AnimationClip, target: SkinnedMesh): boolean {
  for (const track of clip.tracks) {
    if (!/\.(quaternion|position|scale)$/.test(track.name)) continue
    const dot = track.name.lastIndexOf('.')
    const node = track.name.slice(0, dot)
    if (!target.skeleton.bones.some((b) => b.name === node)) return false
  }
  return true
}

export interface LoadedGLTF {
  scene: THREE.Group
  animations?: AnimationClip[]
}

export interface CharacterSetupDeps {
  loadGLTF: (url: string) => Promise<LoadedGLTF>
  onError: (err: unknown) => void
}

/**
 * Resolve the clip sources for a character object, optionally retarget them
 * onto the model's skeleton, compose an upper/lower clip, then either build
 * the sequence player or the single-clip mixer. Stores results on `group.userData`.
 */
export async function setupCharacterAnimation(
  group: THREE.Group,
  content: THREE.Object3D,
  gltf: { animations: AnimationClip[]; scenes?: THREE.Object3D[] },
  config: ObjectConfig,
  deps: CharacterSetupDeps,
): Promise<void> {
  const clips = new Map<string, AnimationClip>()
  for (const c of gltf.animations ?? []) clips.set(c.name, c)
  // scene each clip's tracks were authored on (file-loaded clips carry their own rig)
  const embeddedScene = gltf.scenes?.[0] ?? null
  const clipScenes = new Map<string, THREE.Object3D | null>()
  for (const c of gltf.animations ?? []) clipScenes.set(c.name, embeddedScene)

  // config.clip accepts a name or an embedded-clip index
  const clipName =
    typeof config.clip === 'number'
      ? (gltf.animations ?? [])[Math.max(0, Math.min((gltf.animations?.length ?? 1) - 1, Math.round(config.clip)))]?.name
      : config.clip

  const wanted = new Set<string>()
  if (config.animationSequence) for (const e of config.animationSequence) wanted.add(e.clip)
  if (config.composeClip) {
    wanted.add(config.composeClip.lower)
    wanted.add(config.composeClip.upper)
  }
  if (clipName) wanted.add(clipName)

  // load missing clip files (preset animations are separate GLBs)
  for (const name of wanted) {
    if (hasClip(clips, name)) continue
    if (!config.preset && !config.src) continue
    const urls: string[] = []
    if (config.preset) {
      urls.push(presetClipUrl(config.preset, name))
      if (name !== name.toLowerCase()) urls.push(presetClipUrl(config.preset, name.toLowerCase()))
    }
    for (const url of urls) {
      try {
        const clipGltf = await deps.loadGLTF(url)
        const embedded = clipGltf.animations ?? []
        const inner =
          embedded.find((c) => c.name === name) ??
          embedded.find((c) => c.name.toLowerCase() === name.toLowerCase()) ??
          embedded[0]
        if (inner) {
          if (!inner.name) inner.name = name
          clips.set(name, inner)
          clipScenes.set(name, sceneHoldingBones(clipGltf.scene))
          break
        }
      } catch {
        /* try next url / fall through to warning below */
      }
    }
    if (!hasClip(clips, name)) {
      console.warn(`character: clip "${name}" not found (preset=${config.preset ?? 'none'})`)
    }
  }

  // retarget foreign clips onto this model's skeleton (Mesh2Motion automap)
  if (config.retargetFrom) {
    const target = findSkinnedMesh(content)
    if (target) {
      for (const [name, clip] of [...clips]) {
        if (clipResolvesOnSkeleton(clip, target)) continue
        const sourceScene = clipScenes.get(name) ?? clipSourceScene(gltf)
        if (!sourceScene) continue
        try {
          const service = ImportedAnimationRetargeter.create(sourceScene, target)
          clips.set(name, service.retarget(clip, clip.name || name))
        } catch (err) {
          deps.onError(err)
          console.warn(`character: retarget failed for "${name}":`, err)
        }
      }
    } else {
      console.warn('character: retargetFrom set but model has no skinned mesh')
    }
  }

  // composed upper/lower clip (Mesh2Motion ComposerClipBuilder)
  let composed: AnimationClip | null = null
  if (config.composeClip) {
    const target = findSkinnedMesh(content)
    const lower = getClip(clips, config.composeClip.lower)
    const upper = getClip(clips, config.composeClip.upper)
    if (target && lower && upper) {
      const splitBone = config.composeClip.splitBone ?? 'spine'
      const upperNames = ComposerClipBuilder.upper_body_bone_names(target.skeleton, splitBone)
      composed = ComposerClipBuilder.compose_clip({
        upper_clip: upper,
        lower_clip: lower,
        upper_body_bone_names: upperNames,
        fps: 30,
        name: config.composeClip.name ?? '__composed__',
      })
      clips.set(composed.name, composed)
    } else {
      console.warn('character: composeClip needs a skinned model + both clips')
    }
  }

  const isSequence = !!config.animationSequence?.length
  const isCharacter = !!(config.preset || config.retargetFrom || config.composeClip || config.clip)

  if (isSequence) {
    // sequence player replaces single-clip playback
    const player = createSequencePlayer(group, config.animationSequence!, [...clips.values()])
    group.userData.sequence = player
    return
  }

  if (!isCharacter) return

  // single-clip mixer: composed > configured > first embedded
  const chosen =
    composed ??
    (clipName ? getClip(clips, clipName) : null) ??
    [...clips.values()][0] ??
    null
  if (!chosen) return

  const mixer = new AnimationMixer(group)
  const action = mixer.clipAction(chosen)
  action.play()
  group.userData.mixer = mixer
}

function hasClip(clips: Map<string, AnimationClip>, name: string): boolean {
  return getClip(clips, name) !== null
}

function getClip(clips: Map<string, AnimationClip>, name: string): AnimationClip | null {
  return (
    clips.get(name) ??
    clips.get(name.toLowerCase()) ??
    [...clips.entries()].find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ??
    null
  )
}

/**
 * The scene a clip's tracks were authored on. Preset file clips carry their
 * skeleton inside the same GLB — callers pass it through `gltf`; for embedded
 * clips retargeting uses the model itself (identity mapping, harmless).
 */
/** The loaded scene group when it contains a rig (preset clip files bundle theirs). */
function sceneHoldingBones(root: THREE.Object3D): THREE.Object3D | null {
  let hasBone = false
  root.traverse((o) => {
    if (o.type === 'Bone') hasBone = true
  })
  return hasBone ? root : null
}

function clipSourceScene(gltf: { scenes?: THREE.Object3D[] }): THREE.Object3D | null {
  if (!gltf.scenes) return null
  const scene = gltf.scenes?.[0]
  if (!scene) return null
  let hasBone = false
  scene.traverse((o) => {
    if (o.type === 'Bone') hasBone = true
  })
  return hasBone ? scene : null
}
