/**
 * Viewport.tsx — the interactive 3D viewport (r3f Canvas).
 *
 * Mounts the declarative scene, drives animation every frame, handles
 * selection, transform gizmos, drag-&-drop glTF import and lighting.
 */

import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { OrbitControls, TransformControls, Grid, GizmoHelper, GizmoViewport } from '@react-three/drei'
import { useEffect, useMemo, useReducer, useRef, type FC, type RefObject } from 'react'
import * as THREE from 'three'
import type { ObjectConfig, SceneJSON, Vec3 } from '../schema/sceneSchema'
import { applyObjectConfig, createObject3D, disposeObject } from '../engine/createObject3D'
import { buildLights, disposeLights, getPresetLights } from '../engine/lights'
import { applyTimeToRoot, cameraHasAnimation, collectSceneObjects } from '../engine/buildSceneGraph'
import { drawHud } from '../engine/overlays'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { registry, viewport } from '../engine/registry'
import { applyCameraBase, signalStudioReady } from '../engine/StudioAPI'
import { getDuration, getState, useStudio } from '../store'

/* ------------------------------------------------------------------ */
/* Per-object node                                                     */
/* ------------------------------------------------------------------ */

/** Fields that require a full rebuild when changed (geometry identity). */
function rebuildKey(cfg: ObjectConfig): string {
  return JSON.stringify({
    id: cfg.id,
    type: cfg.type,
    src: cfg.src,
    geometry: cfg.geometry,
  })
}

const ObjectNode: FC<{ config: ObjectConfig }> = ({ config }) => {
  // rebuild only when geometry/identity changes; everything else applies in place
  const key = useMemo(() => rebuildKey(config), [config])
  const object3d = useMemo(
    () =>
      createObject3D(config, {
        onReady: () => registry.notify(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )

  // register / unregister with the imperative registry
  useEffect(() => {
    registry.register(config.id, object3d)
    return () => {
      registry.unregister(config.id, object3d)
      disposeObject(object3d)
    }
  }, [config.id, object3d])

  // apply in-place config (transform / visibility / material / shadows / name)
  useEffect(() => {
    object3d.name = config.name ?? config.id
    applyObjectConfig(object3d, config)
  }, [object3d, config])

  return (
    <primitive
      object={object3d}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        useStudio.getState().select(config.id)
      }}
      onPointerOver={(e: ThreeEvent<PointerEvent>) => {
        e.stopPropagation()
        document.body.style.cursor = 'pointer'
      }}
      onPointerOut={() => {
        document.body.style.cursor = ''
      }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Lights + environment                                                */
/* ------------------------------------------------------------------ */

const Lights: FC<{ scene: SceneJSON; epoch: number }> = ({ scene, epoch }) => {
  const lights = useMemo(() => {
    const cfgs = scene.lights && scene.lights.length ? scene.lights : getPresetLights(scene.settings?.lighting)
    return buildLights(cfgs)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.lights, scene.settings?.lighting, epoch])

  useEffect(() => () => disposeLights(lights), [lights])
  return <primitive object={lights} />
}

/* ------------------------------------------------------------------ */
/* Selection outline                                                   */
/* ------------------------------------------------------------------ */

const SelectionOutline: FC = () => {
  const selectedId = useStudio((s) => s.selectedId)
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => registry.subscribe(force), [])
  const target = registry.get(selectedId)

  const helper = useMemo(() => (target ? new THREE.BoxHelper(target, new THREE.Color('#ff7a1a')) : null), [target])
  useFrame(() => helper?.update())

  useEffect(
    () => () => {
      helper?.dispose()
    },
    [helper],
  )

  if (!helper) return null
  return <primitive object={helper} />
}

/* ------------------------------------------------------------------ */
/* Animation + playback driver                                         */
/* ------------------------------------------------------------------ */

const AnimationDriver: FC = () => {
  const threeCamera = useThree((s) => s.camera) as THREE.PerspectiveCamera
  const controls = useThree((s) => s.controls) as any
  const threeScene = useThree((s) => s.scene)

  useFrame((_, delta) => {
    const s = getState()

    // advance playback at real-time (visual only — batch renders are fixed-step)
    if (s.playing) {
      const dur = getDuration()
      let t = s.time + delta
      if (t >= dur) t = t % dur
      s.setTime(t)
    }

    const camAnim = cameraHasAnimation(s.scene)
    const result = applyTimeToRoot(threeScene, threeCamera, s.scene, s.time, {
      skipId: s.gizmoDragging ? s.selectedId : null,
      applyCamera: camAnim,
    })

    // keep orbit-controls in sync with animated / constrained camera
    if (camAnim && controls && result.cameraTarget) {
      controls.target.set(result.cameraTarget[0], result.cameraTarget[1], result.cameraTarget[2])
    }
  })

  return null
}

/* ------------------------------------------------------------------ */
/* 2D HUD + audio layers                                               */
/* ------------------------------------------------------------------ */

/** Draws overlays + captions onto a DOM canvas every frame (pointer-events: none). */
const HudLayer: FC<{ canvasRef: RefObject<HTMLCanvasElement | null> }> = ({ canvasRef }) => {
  const camera = useThree((s) => s.camera)
  const threeScene = useThree((s) => s.scene)

  useFrame(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const st = getState()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr))
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    drawHud(ctx, st.scene, st.time, camera, w, h, collectSceneObjects(threeScene))
  })

  return null
}

/** Preview of scene.audio tracks during interactive playback. */
const AudioLayer: FC = () => {
  const audio = useStudio((s) => s.scene.audio)
  const epoch = useStudio((s) => s.sceneEpoch)
  const playing = useStudio((s) => s.playing)
  const time = useStudio((s) => s.time)
  const refs = useRef<HTMLAudioElement[]>([])

  useEffect(() => {
    refs.current.forEach((a) => {
      a.pause()
      a.removeAttribute('src')
    })
    refs.current = (audio ?? []).map((track) => {
      const a = new Audio(track.src)
      a.volume = Math.min(1, Math.max(0, track.volume ?? 1))
      a.preload = 'auto'
      return a
    })
    return () => {
      refs.current.forEach((a) => {
        a.pause()
        a.removeAttribute('src')
      })
      refs.current = []
    }
  }, [audio, epoch])

  useEffect(() => {
    const tracks = audio ?? []
    for (let i = 0; i < refs.current.length; i++) {
      const a = refs.current[i]
      const track = tracks[i]
      if (!track) continue
      const local = time - (track.start ?? 0)
      if (playing && local >= 0) {
        if (Math.abs(a.currentTime - local) > 0.3) a.currentTime = local
        if (a.paused) a.play().catch(() => undefined)
      } else {
        if (!a.paused) a.pause()
        const target = Math.max(0, local)
        if (Math.abs(a.currentTime - target) > 0.3) a.currentTime = target
      }
    }
  }, [playing, time, audio])

  return null
}

/* ------------------------------------------------------------------ */
/* Gizmo                                                               */
/* ------------------------------------------------------------------ */

const Gizmo: FC = () => {
  const selectedId = useStudio((s) => s.selectedId)
  const mode = useStudio((s) => s.gizmoMode)
  const autoKey = useStudio((s) => s.autoKey)
  const [, force] = useReducer((x: number) => x + 1, 0)
  useEffect(() => registry.subscribe(force), [])
  const object = registry.get(selectedId)

  if (!object) return null

  // pivot (hinge) objects carry their rotation on the hinge group
  const rotObj = (object.userData.hinge as THREE.Object3D | undefined) ?? object
  // rotate mode must attach to the hinge so drags match the constraint
  const attach = mode === 'rotate' ? rotObj : object

  const readChannel = (): { channel: 'position' | 'rotation' | 'scale'; value: Vec3 } => {
    if (mode === 'rotate') return { channel: 'rotation', value: [rotObj.rotation.x, rotObj.rotation.y, rotObj.rotation.z] }
    if (mode === 'scale') return { channel: 'scale', value: [object.scale.x, object.scale.y, object.scale.z] }
    return { channel: 'position', value: [object.position.x, object.position.y, object.position.z] }
  }

  return (
    <TransformControls
      object={attach}
      mode={mode}
      size={0.9}
      onMouseDown={() => {
        const st = getState()
        st.pushUndo(true)
        st.setGizmoDragging(true)
      }}
      onObjectChange={() => {
        const st = getState()
        if (!st.gizmoDragging || !st.selectedId) return
        const { channel, value } = readChannel()
        st.updateObject(st.selectedId, { [channel]: value } as Partial<ObjectConfig>)
      }}
      onMouseUp={() => {
        const st = getState()
        st.setGizmoDragging(false)
        if (st.autoKey && st.selectedId) {
          const { channel, value } = readChannel()
          st.addKeyframe(st.selectedId, channel, st.time, value)
        }
      }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Viewport contents                                                   */
/* ------------------------------------------------------------------ */

const ViewportContent: FC<{ hudRef: RefObject<HTMLCanvasElement | null> }> = ({ hudRef }) => {
  const scene = useStudio((s) => s.scene)
  const epoch = useStudio((s) => s.sceneEpoch)
  const showGrid = useStudio((s) => s.showGrid)

  // expose handles for StudioAPI (must run before applyCameraBase below)
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const controls = useThree((s) => s.controls)
  useEffect(() => {
    viewport.gl = gl as THREE.WebGLRenderer
    viewport.camera = camera as THREE.PerspectiveCamera
    viewport.controls = controls as any
  }, [gl, camera, controls])

  // re-apply base camera whenever a new scene is loaded or controls become available
  useEffect(() => {
    applyCameraBase()
  }, [epoch, controls])

  const bg = scene.settings?.background ?? '#101014'
  const fog = scene.settings?.fog

  return (
    <>
      <color attach="background" args={[bg]} />
      {fog && <fog attach="fog" args={[fog.color, fog.near, fog.far]} />}

      <Lights scene={scene} epoch={epoch} />

      {showGrid && (
        <Grid
          infiniteGrid
          cellSize={1}
          cellThickness={0.6}
          cellColor="#3a3a42"
          sectionSize={10}
          sectionThickness={1.1}
          sectionColor="#5a5a66"
          fadeDistance={120}
          fadeStrength={1.5}
          position={[0, -0.001, 0]}
        />
      )}

      {scene.objects.map((cfg) => (
        <ObjectNode key={cfg.id + epoch} config={cfg} />
      ))}

      <SelectionOutline />
      <Gizmo />
      <AnimationDriver />
      <HudLayer canvasRef={hudRef} />
      <AudioLayer />

      <OrbitControls
        makeDefault
        enableDamping
        dampingFactor={0.08}
        minDistance={0.3}
        maxDistance={400}
        maxPolarAngle={Math.PI * 0.98}
      />

      <GizmoHelper alignment="bottom-right" margin={[76, 76]}>
        <GizmoViewport axisColors={['#ff5555', '#55ff55', '#5588ff']} labelColor="#111111" hideNegativeAxes />
      </GizmoHelper>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Drag & drop glTF                                                    */
/* ------------------------------------------------------------------ */

function isModelFile(name: string): boolean {
  return /\.(glb|gltf)$/i.test(name)
}

/* ------------------------------------------------------------------ */
/* Exported Viewport                                                   */
/* ------------------------------------------------------------------ */

export function Viewport() {
  const addObject = useStudio((s) => s.addObject)
  const select = useStudio((s) => s.select)
  const hudRef = useRef<HTMLCanvasElement | null>(null)

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer.files ?? [])
    for (const file of files) {
      if (!isModelFile(file.name)) continue
      const url = URL.createObjectURL(file)
      const id = addObject({
        type: 'gltf',
        name: file.name.replace(/\.(glb|gltf)$/i, ''),
        src: url,
        position: [0, 0.5, 0],
      })
      select(id)
    }
    // also accept dropped JSON scene files
    const jsonFile = files.find((f) => /\.json$/i.test(f.name))
    if (jsonFile) {
      jsonFile.text().then((text) => {
        getState().loadSceneText(text)
      })
    }
  }

  return (
    <div className="viewport" onDrop={handleDrop} onDragOver={(e) => e.preventDefault()}>
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance', stencil: true }}
        camera={{ fov: 50, near: 0.1, far: 2000, position: [7, 5, 9] }}
        onCreated={({ gl, scene }) => {
          gl.shadowMap.enabled = true
          gl.shadowMap.type = THREE.PCFSoftShadowMap
          gl.outputColorSpace = THREE.SRGBColorSpace
          // match batch-renderer look: filmic ACES + offline studio IBL
          gl.toneMapping = THREE.ACESFilmicToneMapping
          gl.toneMappingExposure = 1.08
          gl.localClippingEnabled = true // clipping-plane cutaways (stencil caps too)
          const pmrem = new THREE.PMREMGenerator(gl)
          const room = new RoomEnvironment()
          const envRT = pmrem.fromScene(room, 0.04)
          scene.environment = envRT.texture
          scene.environmentIntensity = 0.45
          room.traverse((o: any) => {
            o.geometry?.dispose?.()
            const m = o.material
            if (m) (Array.isArray(m) ? m : [m]).forEach((mm: any) => mm.dispose?.())
          })
          pmrem.dispose()
          setTimeout(() => signalStudioReady(), 0)
        }}
        onPointerMissed={() => {
          // never deselect in the middle of a gizmo drag
          if (getState().gizmoDragging) return
          select(null)
        }}
      >
        <ViewportContent hudRef={hudRef} />
      </Canvas>

      <canvas ref={hudRef} className="hud-overlay" />

      <div className="viewport-hint">
        LMB orbit · RMB pan · wheel zoom · <b>G/R/S</b> gizmo · <b>Space</b> play · <b>Del</b> delete
      </div>
    </div>
  )
}
