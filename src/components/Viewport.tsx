/**
 * Viewport.tsx — the interactive 3D viewport (r3f Canvas).
 *
 * Mounts the declarative scene, drives animation every frame, handles
 * selection, transform gizmos, drag-&-drop glTF import and lighting.
 */

import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { OrbitControls, TransformControls, Grid, GizmoHelper, GizmoViewport } from '@react-three/drei'
import { useEffect, useMemo, useReducer, type FC } from 'react'
import * as THREE from 'three'
import type { ObjectConfig, SceneJSON, Vec3 } from '../schema/sceneSchema'
import { applyObjectConfig, createObject3D, disposeObject } from '../engine/createObject3D'
import { buildLights, disposeLights, getPresetLights } from '../engine/lights'
import { applyTimeToRoot, cameraHasAnimation, sampleCamera } from '../engine/buildSceneGraph'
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
    applyTimeToRoot(threeScene, threeCamera, s.scene, s.time, {
      skipId: s.gizmoDragging ? s.selectedId : null,
      applyCamera: camAnim,
    })

    // keep orbit-controls in sync with animated camera so damping doesn't fight it
    if (camAnim && controls) {
      const sample = sampleCamera(s.scene, s.time)
      controls.target.set(sample.target[0], sample.target[1], sample.target[2])
    }
  })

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

  const readChannel = (): { channel: 'position' | 'rotation' | 'scale'; value: Vec3 } => {
    if (mode === 'rotate') return { channel: 'rotation', value: [object.rotation.x, object.rotation.y, object.rotation.z] }
    if (mode === 'scale') return { channel: 'scale', value: [object.scale.x, object.scale.y, object.scale.z] }
    return { channel: 'position', value: [object.position.x, object.position.y, object.position.z] }
  }

  return (
    <TransformControls
      object={object}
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

const ViewportContent: FC = () => {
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
        gl={{ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' }}
        camera={{ fov: 50, near: 0.1, far: 2000, position: [7, 5, 9] }}
        onCreated={({ gl }) => {
          gl.shadowMap.enabled = true
          gl.shadowMap.type = THREE.PCFSoftShadowMap
          gl.outputColorSpace = THREE.SRGBColorSpace
          gl.toneMapping = THREE.NoToneMapping
          setTimeout(() => signalStudioReady(), 0)
        }}
        onPointerMissed={() => {
          // never deselect in the middle of a gizmo drag
          if (getState().gizmoDragging) return
          select(null)
        }}
      >
        <ViewportContent />
      </Canvas>

      <div className="viewport-hint">
        LMB orbit · RMB pan · wheel zoom · <b>G/R/S</b> gizmo · <b>Space</b> play · <b>Del</b> delete
      </div>
    </div>
  )
}
