/**
 * Properties.tsx — right panel inspector.
 *
 * With nothing selected it shows Scene + Camera properties; with an object
 * selected it shows exact numeric transforms, material PBR controls,
 * geometry-specific fields, shadow/visibility flags and keyframe diamonds
 * per animation channel (Blender-style).
 */

import type { Keyframe, ObjectConfig, Track, Vec3 } from '../schema/sceneSchema'
import { unwrapTrack } from '../schema/sceneSchema'
import { findKeyframeIndex } from '../engine/animation'
import {
  getSelectedObject,
  toggleCameraKeyframe,
  toggleObjectKeyframe,
  useStudio,
  type CameraChannel,
  type ObjectChannel,
} from '../store'
import { Button, Checkbox, ColorInput, NumberInput, Section, SelectInput, SliderInput, Vec3Input } from './ui'

const DEG = 180 / Math.PI
const RAD = Math.PI / 180

export function Properties() {
  const selectedId = useStudio((s) => s.selectedId)
  const obj = useStudio(getSelectedObject)

  return (
    <div className="panel properties">
      <div className="panel-title">Properties</div>
      <div className="properties-scroll">{obj ? <ObjectProperties obj={obj} /> : <SceneProperties />}</div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Scene + camera (no selection)                                       */
/* ------------------------------------------------------------------ */

function SceneProperties() {
  const scene = useStudio((s) => s.scene)
  const time = useStudio((s) => s.time)
  const updateSettings = useStudio((s) => s.updateSettings)
  const updateCamera = useStudio((s) => s.updateCamera)
  const setLightingPreset = useStudio((s) => s.setLightingPreset)
  const pushUndo = useStudio((s) => s.pushUndo)

  const settings = scene.settings ?? {}
  const cam = scene.camera
  const camAnim = cam.animation ?? {}

  return (
    <>
      <Section title="Scene">
        <div className="field-row">
          <span className="field-label">Name</span>
          <input
            className="text-input"
            value={scene.name ?? ''}
            placeholder="Untitled Scene"
            onFocus={() => pushUndo()}
            onChange={(e) => useStudio.setState((s) => ({ scene: { ...s.scene, name: e.target.value } }))}
          />
        </div>
        <div className="field-row">
          <span className="field-label">Background</span>
          <ColorInput value={settings.background ?? '#101014'} onChange={(v) => updateSettings({ background: v })} />
        </div>
        <div className="grid2">
          <NumberInput label="FPS" value={settings.fps ?? 30} step={1} min={1} max={240} onChange={(v) => updateSettings({ fps: Math.round(v) })} />
          <NumberInput label="Duration" value={settings.duration ?? 5} step={0.5} min={0.1} onChange={(v) => updateSettings({ duration: v })} />
        </div>
        <div className="grid2">
          <NumberInput label="W" value={settings.width ?? 1280} step={2} min={16} onChange={(v) => updateSettings({ width: Math.round(v) })} />
          <NumberInput label="H" value={settings.height ?? 720} step={2} min={16} onChange={(v) => updateSettings({ height: Math.round(v) })} />
        </div>
        <div className="field-row">
          <span className="field-label">Lighting</span>
          <SelectInput
            value={settings.lighting ?? 'studio'}
            onChange={(v) => setLightingPreset(v)}
            options={[
              { value: 'studio', label: 'Studio' },
              { value: 'sunset', label: 'Sunset' },
              { value: 'cyberpunk', label: 'Cyberpunk' },
              { value: 'flat', label: 'Flat' },
            ]}
          />
        </div>
        <Checkbox checked={settings.shadow !== false} onChange={(v) => updateSettings({ shadow: v })} label="Shadows" />
        <Checkbox
          checked={!!settings.fog}
          onChange={(v) => updateSettings({ fog: v ? { color: '#101014', near: 20, far: 90 } : undefined as any })}
          label="Fog"
        />
      </Section>

      <Section
        title="Camera"
        right={
          <button className="key-diamond" title="Keyframe camera position at current time" onClick={() => toggleCameraKeyframe('position')}>
            {hasKey(camAnim.position, time) ? '◆' : '◇'}
          </button>
        }
      >
        <div className="field-row">
          <span className="field-label">Position</span>
          <Vec3Input value={cam.position} onChange={(v) => updateCamera({ position: v })} step={0.5} />
        </div>
        <div className="field-row">
          <span className="field-label">Target</span>
          <Vec3Input value={cam.target} onChange={(v) => updateCamera({ target: v })} step={0.5} />
        </div>
        <div className="grid2">
          <NumberInput label="FOV°" value={cam.fov ?? 50} step={1} min={5} max={175} onChange={(v) => updateCamera({ fov: v })} />
          <NumberInput
            label="f/ mm"
            value={focalOf(cam.fov ?? 50)}
            step={1}
            min={1}
            onChange={(v) => updateCamera({ fov: fovOf(v) })}
          />
        </div>
        <div className="grid2">
          <NumberInput label="Near" value={cam.near ?? 0.1} step={0.05} min={0.01} onChange={(v) => updateCamera({ near: v })} />
          <NumberInput label="Far" value={cam.far ?? 1000} step={100} min={10} onChange={(v) => updateCamera({ far: v })} />
        </div>
        <div className="track-summary">
          Camera tracks:{' '}
          {Object.keys(camAnim).length === 0
            ? 'none'
            : Object.entries(camAnim)
                .filter(([k]) => k !== 'loop')
                .map(([k, v]) => `${k}(${unwrapTrack(v as Track).keyframes.length}${unwrapTrack(v as Track).loop ? ' ∞' : ''})`)
                .join(' · ')}
        </div>
        <div className="hint">Tip: with the scene panel open, use ◇ next to each channel to key the camera at the current frame.</div>
      </Section>

      <Section title="About">
        <div className="hint">
          Select an object in the viewport or outliner to edit its transform, material and keyframes. Load / export the full
          <b> scene.json</b> from the toolbar — that's what AI agents drive via <code>window.StudioAPI</code>.
        </div>
      </Section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Object properties                                                   */
/* ------------------------------------------------------------------ */

function ObjectProperties({ obj }: { obj: ObjectConfig }) {
  const time = useStudio((s) => s.time)
  const autoKey = useStudio((s) => s.autoKey)
  const updateObject = useStudio((s) => s.updateObject)
  const removeObject = useStudio((s) => s.removeObject)
  const pushUndo = useStudio((s) => s.pushUndo)

  const anim = obj.animation ?? {}
  const material = obj.material ?? {}

  const keyBtn = (channel: ObjectChannel, title: string) => (
    <button
      className={`key-diamond ${hasKey(anim[channel], time) ? 'on' : ''}`}
      title={`${title} — keyframe at current time (auto-key adds automatically while dragging)`}
      onClick={() => toggleObjectKeyframe(obj.id, channel)}
    >
      {hasKey(anim[channel], time) ? '◆' : '◇'}
    </button>
  )

  const setPos = (position: Vec3) => updateObject(obj.id, { position })
  const setRotDeg = (deg: Vec3) => updateObject(obj.id, { rotation: [deg[0] * RAD, deg[1] * RAD, deg[2] * RAD] })
  const setScale = (scale: Vec3) => updateObject(obj.id, { scale })

  const rotDeg: Vec3 = [
    (obj.rotation?.[0] ?? 0) * DEG,
    (obj.rotation?.[1] ?? 0) * DEG,
    (obj.rotation?.[2] ?? 0) * DEG,
  ]

  return (
    <>
      <Section
        title={
          <span className="obj-title">
            <span className="type-chip">{obj.type}</span>
            {obj.name ?? obj.id}
          </span>
        }
        right={
          <button className="icon-btn danger" title="Delete object" onClick={() => removeObject(obj.id)}>
            ✕
          </button>
        }
      >
        <div className="field-row">
          <span className="field-label">Name</span>
          <input
            className="text-input"
            value={obj.name ?? ''}
            placeholder={obj.id}
            onFocus={() => pushUndo()}
            onChange={(e) => updateObject(obj.id, { name: e.target.value })}
          />
        </div>
        <div className="field-row">
          <span className="field-label">ID</span>
          <code className="id-code">{obj.id}</code>
        </div>
        <div className="check-row">
          <Checkbox checked={obj.visible !== false} onChange={(v) => updateObject(obj.id, { visible: v })} label="Visible" />
          <Checkbox
            checked={obj.castShadow ?? obj.type !== 'plane'}
            onChange={(v) => updateObject(obj.id, { castShadow: v })}
            label="Cast shadow"
          />
          <Checkbox checked={obj.receiveShadow ?? true} onChange={(v) => updateObject(obj.id, { receiveShadow: v })} label="Receive" />
        </div>
      </Section>

      <Section title="Transform" right={autoKey ? <span className="autokey-chip">AUTO KEY</span> : undefined}>
        <div className="channel-row">
          <span className="channel-label">Location</span>
          <Vec3Input value={obj.position ?? [0, 0, 0]} onChange={setPos} step={0.1} />
          {keyBtn('position', 'Key location')}
        </div>
        <div className="channel-row">
          <span className="channel-label">Rotation °</span>
          <Vec3Input value={rotDeg} onChange={setRotDeg} step={5} />
          {keyBtn('rotation', 'Key rotation')}
        </div>
        <div className="channel-row">
          <span className="channel-label">Scale</span>
          <Vec3Input value={obj.scale ?? [1, 1, 1]} onChange={setScale} step={0.05} />
          {keyBtn('scale', 'Key scale')}
        </div>
      </Section>

      <Section title="Material">
        <div className="field-row">
          <span className="field-label">Base color</span>
          <ColorInput value={material.color ?? '#c9c9c9'} onChange={(v) => updateObject(obj.id, { material: { ...material, color: v } })} />
        </div>
        <div className="field-row">
          <span className="field-label">Emissive</span>
          <ColorInput
            value={material.emissive ?? '#000000'}
            onChange={(v) => updateObject(obj.id, { material: { ...material, emissive: v } })}
          />
        </div>
        <SliderInput
          label="Roughness"
          value={material.roughness ?? 0.55}
          onChange={(v) => updateObject(obj.id, { material: { ...material, roughness: v } })}
        />
        <SliderInput
          label="Metalness"
          value={material.metalness ?? 0}
          onChange={(v) => updateObject(obj.id, { material: { ...material, metalness: v } })}
        />
        <div className="channel-row">
          <span className="channel-label">Opacity</span>
          <SliderInput
            label=""
            value={material.opacity ?? 1}
            onChange={(v) => updateObject(obj.id, { material: { ...material, opacity: v, transparent: v < 1 } })}
          />
          {keyBtn('opacity', 'Key opacity')}
        </div>
        <SliderInput
          label="Emissive ×"
          value={material.emissiveIntensity ?? 1}
          min={0}
          max={10}
          step={0.1}
          onChange={(v) => updateObject(obj.id, { material: { ...material, emissiveIntensity: v } })}
        />
        <div className="check-row">
          <Checkbox
            checked={material.wireframe ?? false}
            onChange={(v) => updateObject(obj.id, { material: { ...material, wireframe: v } })}
            label="Wireframe"
          />
          <Checkbox
            checked={material.flatShading ?? false}
            onChange={(v) => updateObject(obj.id, { material: { ...material, flatShading: v } })}
            label="Flat"
          />
        </div>
        <div className="field-row">
          <span className="field-label">Side</span>
          <SelectInput
            value={material.side ?? 'front'}
            onChange={(v) => updateObject(obj.id, { material: { ...material, side: v as any } })}
            options={[
              { value: 'front', label: 'Front' },
              { value: 'back', label: 'Back' },
              { value: 'double', label: 'Double' },
            ]}
          />
        </div>
        <div className="field-row">
          <span className="field-label">Shading</span>
          <SelectInput
            value={material.shading ?? 'standard'}
            onChange={(v) => updateObject(obj.id, { material: { ...material, shading: v as any } })}
            options={[
              { value: 'standard', label: 'Standard (PBR)' },
              { value: 'toon', label: 'Toon (cartoon)' },
            ]}
          />
        </div>
        <div className="channel-row">
          <span className="channel-label">Ghost</span>
          <SliderInput
            label=""
            value={material.ghost ?? 0}
            onChange={(v) => updateObject(obj.id, { material: { ...material, ghost: v } })}
          />
          {keyBtn('ghost', 'Key ghost (X-ray)')}
        </div>
        <div className="check-row">
          <Checkbox
            checked={!!material.outline}
            onChange={(v) =>
              updateObject(obj.id, { material: { ...material, outline: v ? { color: '#101014', thickness: 0.02 } : undefined } })
            }
            label="Outline"
          />
        </div>
        {material.outline && (
          <>
            <div className="field-row">
              <span className="field-label">Outline col</span>
              <ColorInput
                value={material.outline.color ?? '#101014'}
                onChange={(v) => updateObject(obj.id, { material: { ...material, outline: { ...material.outline!, color: v } } })}
              />
            </div>
            <SliderInput
              label="Thickness"
              value={material.outline.thickness ?? 0.02}
              min={0}
              max={0.1}
              step={0.005}
              onChange={(v) => updateObject(obj.id, { material: { ...material, outline: { ...material.outline!, thickness: v } } })}
            />
          </>
        )}
        <div className="check-row">
          <Checkbox
            checked={!!material.clippingPlane}
            onChange={(v) =>
              updateObject(obj.id, {
                material: { ...material, clippingPlane: v ? { normal: [1, 0, 0], constant: 0, space: 'world' } : undefined },
              })
            }
            label="Clipping plane"
          />
        </div>
        {material.clippingPlane && (
          <>
            <div className="channel-row">
              <span className="channel-label">Constant</span>
              <SliderInput
                label=""
                value={material.clippingPlane.constant}
                min={-5}
                max={5}
                step={0.05}
                onChange={(v) => updateObject(obj.id, { material: { ...material, clippingPlane: { ...material.clippingPlane!, constant: v } } })}
              />
              {keyBtn('clip', 'Key clipping constant')}
            </div>
            <div className="field-row">
              <span className="field-label">Normal</span>
              <Vec3Input
                value={material.clippingPlane.normal}
                onChange={(v) => updateObject(obj.id, { material: { ...material, clippingPlane: { ...material.clippingPlane!, normal: v } } })}
                step={0.1}
              />
            </div>
            <div className="field-row">
              <span className="field-label">Cap color</span>
              <ColorInput
                value={material.clippingPlane.capColor ?? ''}
                onChange={(v) =>
                  updateObject(obj.id, {
                    material: { ...material, clippingPlane: { ...material.clippingPlane!, capColor: v || undefined } },
                  })
                }
              />
            </div>
            <div className="field-row">
              <span className="field-label">Space</span>
              <SelectInput
                value={material.clippingPlane.space ?? 'world'}
                onChange={(v) => updateObject(obj.id, { material: { ...material, clippingPlane: { ...material.clippingPlane!, space: v as any } } })}
                options={[
                  { value: 'world', label: 'World' },
                  { value: 'local', label: 'Local (follows object)' },
                ]}
              />
            </div>
          </>
        )}
      </Section>

      <GeometrySection obj={obj} updateObject={updateObject} pushUndo={pushUndo} />

      <DriversSection obj={obj} updateObject={updateObject} pushUndo={pushUndo} />

      <Section
        title="Animation"
        right={
          Object.keys(anim).length > 0 ? (
            <button className="mini-btn" title="Remove all keyframes from this object" onClick={() => useStudio.getState().clearAnimation(obj.id)}>
              Clear
            </button>
          ) : undefined
        }
      >
        {Object.keys(anim).length === 0 ? (
          <div className="hint">
            No keyframes yet. Move the timeline playhead, press <b>◆</b> on a channel (or enable Auto-Key and transform the
            object) to animate.
          </div>
        ) : (
          <div className="track-list">
            {(Object.entries(anim)
              .filter(([k]) => k !== 'loop')
              .map(([channel, track]) => [channel, unwrapTrack(track as Track)] as const)).map(([channel, unwrapped]) => (
              <div key={channel} className="track-item">
                <span>
                  {channel}
                  {unwrapped.loop ? ' ∞' : ''}
                </span>
                <span className="track-count">{unwrapped.keyframes.length} keys</span>
                <button
                  className="mini-btn"
                  onClick={() => {
                    const t = useStudio.getState().time
                    const idx = findKeyframeIndex(unwrapped.keyframes, t)
                    if (idx >= 0) useStudio.getState().removeKeyframe(obj.id, channel as ObjectChannel, unwrapped.keyframes[idx].time)
                  }}
                  title="Remove keyframe at current time"
                >
                  −key
                </button>
              </div>
            ))}
          </div>
        )}
      </Section>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Geometry-specific fields                                            */
/* ------------------------------------------------------------------ */

function GeometrySection({
  obj,
  updateObject,
  pushUndo,
}: {
  obj: ObjectConfig
  updateObject: (id: string, patch: Partial<ObjectConfig>) => void
  pushUndo: () => void
}) {
  const g = obj.geometry ?? {}
  const setG = (patch: Partial<typeof g>) => updateObject(obj.id, { geometry: { ...g, ...patch } })

  let body: React.ReactNode = null
  switch (obj.type) {
    case 'box':
      body = (
        <div className="grid3">
          <NumberInput label="W" value={g.width ?? 1} step={0.1} min={0.01} onChange={(v) => setG({ width: v })} />
          <NumberInput label="H" value={g.height ?? 1} step={0.1} min={0.01} onChange={(v) => setG({ height: v })} />
          <NumberInput label="D" value={g.depth ?? 1} step={0.1} min={0.01} onChange={(v) => setG({ depth: v })} />
        </div>
      )
      break
    case 'sphere':
      body = (
        <>
          <NumberInput label="Radius" value={g.radius ?? 0.5} step={0.1} min={0.01} onChange={(v) => setG({ radius: v })} />
          <div className="grid2">
            <NumberInput label="Seg W" value={g.widthSegments ?? 32} step={4} min={3} onChange={(v) => setG({ widthSegments: Math.round(v) })} />
            <NumberInput label="Seg H" value={g.heightSegments ?? 16} step={2} min={2} onChange={(v) => setG({ heightSegments: Math.round(v) })} />
          </div>
        </>
      )
      break
    case 'cylinder':
      body = (
        <div className="grid3">
          <NumberInput label="rTop" value={g.radiusTop ?? 0.5} step={0.1} min={0} onChange={(v) => setG({ radiusTop: v })} />
          <NumberInput label="rBot" value={g.radiusBottom ?? 0.5} step={0.1} min={0} onChange={(v) => setG({ radiusBottom: v })} />
          <NumberInput label="H" value={g.height ?? 1} step={0.1} min={0.01} onChange={(v) => setG({ height: v })} />
        </div>
      )
      break
    case 'cone':
      body = (
        <div className="grid2">
          <NumberInput label="Radius" value={g.radius ?? 0.5} step={0.1} min={0.01} onChange={(v) => setG({ radius: v })} />
          <NumberInput label="H" value={g.height ?? 1} step={0.1} min={0.01} onChange={(v) => setG({ height: v })} />
        </div>
      )
      break
    case 'plane':
      body = (
        <div className="grid2">
          <NumberInput label="W" value={g.width ?? 1} step={0.5} min={0.01} onChange={(v) => setG({ width: v })} />
          <NumberInput label="H" value={g.height ?? 1} step={0.5} min={0.01} onChange={(v) => setG({ height: v })} />
        </div>
      )
      break
    case 'torus':
      body = (
        <div className="grid2">
          <NumberInput label="Radius" value={g.radius ?? 0.5} step={0.1} min={0.01} onChange={(v) => setG({ radius: v })} />
          <NumberInput label="Tube" value={g.tube ?? 0.2} step={0.05} min={0.01} onChange={(v) => setG({ tube: v })} />
        </div>
      )
      break
    case 'text':
      body = (
        <>
          <div className="field-row">
            <span className="field-label">Text</span>
            <input
              className="text-input"
              value={g.text ?? 'Text'}
              onFocus={() => pushUndo()}
              onChange={(e) => setG({ text: e.target.value })}
            />
          </div>
          <div className="grid3">
            <NumberInput label="Size" value={g.size ?? 1} step={0.1} min={0.05} onChange={(v) => setG({ size: v })} />
            <NumberInput label="Depth" value={g.depth ?? 0.2} step={0.05} min={0} onChange={(v) => setG({ depth: v })} />
            <span />
          </div>
          <Checkbox checked={g.bevel ?? false} onChange={(v) => setG({ bevel: v })} label="Bevel" />
        </>
      )
      break
    case 'gltf':
      body = (
        <>
          <div className="field-row">
            <span className="field-label">Model URL</span>
            <input
              className="text-input"
              value={obj.src ?? ''}
              placeholder="https://…/model.glb"
              onFocus={() => pushUndo()}
              onChange={(e) => updateObject(obj.id, { src: e.target.value })}
            />
          </div>
          <div className="field-row">
            <span className="field-label">Node name</span>
            <input
              className="text-input"
              value={obj.nodeName ?? ''}
              placeholder="extract sub-object by name"
              onFocus={() => pushUndo()}
              onChange={(e) => updateObject(obj.id, { nodeName: e.target.value || undefined })}
            />
          </div>
          <div className="grid2">
            <NumberInput
              label="Height"
              value={obj.targetHeight ?? 0}
              step={0.1}
              min={0}
              onChange={(v) => updateObject(obj.id, { targetHeight: v > 0 ? v : undefined })}
            />
            <NumberInput
              label="Clip ×"
              value={obj.clipSpeed ?? 1}
              step={0.1}
              min={0.01}
              onChange={(v) => updateObject(obj.id, { clipSpeed: v })}
            />
          </div>
          <div className="check-row">
            <Checkbox checked={obj.autoGround ?? false} onChange={(v) => updateObject(obj.id, { autoGround: v })} label="Auto-ground (y=0)" />
            <Checkbox
              checked={obj.clip !== undefined}
              onChange={(v) => updateObject(obj.id, { clip: v ? 0 : undefined })}
              label="Play clip"
            />
          </div>
        </>
      )
      break
    case 'arrow':
      body = (
        <div className="grid3">
          <NumberInput label="Len" value={g.length ?? 1} step={0.1} min={0.05} onChange={(v) => setG({ length: v })} />
          <NumberInput label="Head L" value={g.headLength ?? 0.3} step={0.05} min={0.02} onChange={(v) => setG({ headLength: v })} />
          <NumberInput label="Head R" value={g.headRadius ?? 0.12} step={0.02} min={0.01} onChange={(v) => setG({ headRadius: v })} />
        </div>
      )
      break
    case 'dashedArc':
      body = (
        <>
          <div className="field-row">
            <span className="field-label">From</span>
            <Vec3Input value={g.from ?? [-2, 0, 0]} onChange={(v) => setG({ from: v })} step={0.5} />
          </div>
          <div className="field-row">
            <span className="field-label">To</span>
            <Vec3Input value={g.to ?? [2, 0, 0]} onChange={(v) => setG({ to: v })} step={0.5} />
          </div>
          <div className="grid3">
            <NumberInput label="Arc" value={g.arcHeight ?? 1.5} step={0.1} onChange={(v) => setG({ arcHeight: v })} />
            <NumberInput label="Dashes" value={g.dashes ?? 16} step={1} min={2} onChange={(v) => setG({ dashes: Math.round(v) })} />
            <NumberInput label="Thick" value={g.tube ?? 0.045} step={0.005} min={0.005} onChange={(v) => setG({ tube: v })} />
          </div>
          <div className="channel-row">
            <span className="channel-label">Progress</span>
            <SliderInput label="" value={g.progress ?? 1} onChange={(v) => setG({ progress: v })} />
            {(() => (
              <button
                className={`key-diamond ${hasKey(obj.animation?.progress, useStudio.getState().time) ? 'on' : ''}`}
                title="Key progress at current time"
                onClick={() => toggleObjectKeyframe(obj.id, 'progress')}
              >
                {hasKey(obj.animation?.progress, useStudio.getState().time) ? '◆' : '◇'}
              </button>
            ))()}
          </div>
          <div className="grid2">
            <div className="field-row">
              <span className="field-label">Color A</span>
              <ColorInput value={g.colorA ?? '#ffffff'} onChange={(v) => setG({ colorA: v })} />
            </div>
            <div className="field-row">
              <span className="field-label">Color B</span>
              <ColorInput value={g.colorB ?? '#ff7a1a'} onChange={(v) => setG({ colorB: v })} />
            </div>
          </div>
        </>
      )
      break
    case 'extrude':
      body = (
        <>
          <div className="field-row">
            <span className="field-label">Points</span>
            <textarea
              className="text-input"
              rows={3}
              spellCheck={false}
              value={JSON.stringify(g.points ?? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]])}
              onFocus={() => pushUndo()}
              onChange={(e) => {
                try {
                  const pts = JSON.parse(e.target.value)
                  if (Array.isArray(pts) && pts.every((p: unknown) => Array.isArray(p) && p.length === 2)) setG({ points: pts })
                } catch {
                  /* mid-edit invalid JSON — ignore */
                }
              }}
            />
          </div>
          <NumberInput label="Depth" value={g.depth ?? 0.2} step={0.05} min={0.01} onChange={(v) => setG({ depth: v })} />
        </>
      )
      break
    case 'emitter':
      body = (
        <>
          <div className="grid3">
            <NumberInput label="Count" value={g.count ?? 120} step={10} min={1} onChange={(v) => setG({ count: Math.round(v) })} />
            <NumberInput label="Life" value={g.lifetime ?? 1.2} step={0.1} min={0.05} onChange={(v) => setG({ lifetime: v })} />
            <NumberInput label="Grav" value={g.gravity ?? -4.9} step={0.1} onChange={(v) => setG({ gravity: v })} />
          </div>
          <div className="field-row">
            <span className="field-label">Velocity</span>
            <Vec3Input value={g.velocity ?? [0, 2, 0]} onChange={(v) => setG({ velocity: v })} step={0.5} />
          </div>
          <div className="grid3">
            <NumberInput label="Spread" value={g.spread ?? 0.4} step={0.05} min={0} max={2} onChange={(v) => setG({ spread: v })} />
            <NumberInput label="Size" value={g.particleSize ?? 0.08} step={0.01} min={0.005} onChange={(v) => setG({ particleSize: v })} />
            <NumberInput label="Seed" value={g.seed ?? 1} step={1} min={0} onChange={(v) => setG({ seed: Math.round(v) })} />
          </div>
          <div className="field-row">
            <span className="field-label">Shape</span>
            <SelectInput
              value={g.shape ?? 'point'}
              onChange={(v) => setG({ shape: v as any })}
              options={[
                { value: 'point', label: 'Point' },
                { value: 'sphere', label: 'Sphere' },
                { value: 'box', label: 'Box' },
              ]}
            />
          </div>
          <div className="grid2">
            <div className="field-row">
              <span className="field-label">Start</span>
              <ColorInput value={g.colorStart ?? '#ffd54a'} onChange={(v) => setG({ colorStart: v })} />
            </div>
            <div className="field-row">
              <span className="field-label">End</span>
              <ColorInput value={g.colorEnd ?? '#ff4a2d'} onChange={(v) => setG({ colorEnd: v })} />
            </div>
          </div>
        </>
      )
      break
  }

  if (!body) return null
  return <Section title={obj.type === 'gltf' ? 'Model' : 'Geometry'}>{body}</Section>
}

/* ------------------------------------------------------------------ */
/* Procedural drivers                                                  */
/* ------------------------------------------------------------------ */

const DRIVER_TEMPLATES: { label: string; make: () => NonNullable<ObjectConfig['drivers']>[number] }[] = [
  { label: '+ Spin Y', make: () => ({ type: 'spin', axis: 'y', speed: 1.5 }) },
  { label: '+ Oscillate', make: () => ({ type: 'oscillate', prop: 'position', axis: 'y', amp: 0.3, freq: 0.5 }) },
  { label: '+ Orbit', make: () => ({ type: 'orbit', center: [0, 1, 0], radius: 3, speed: 1 }) },
  { label: '+ Bounce', make: () => ({ type: 'bounce', amp: 0.5, freq: 1 }) },
]

function DriversSection({
  obj,
  updateObject,
  pushUndo,
}: {
  obj: ObjectConfig
  updateObject: (id: string, patch: Partial<ObjectConfig>) => void
  pushUndo: () => void
}) {
  const drivers = obj.drivers ?? []
  return (
    <Section title="Drivers" right={<span className="hint">{drivers.length} rule(s)</span>}>
      {drivers.length === 0 && (
        <div className="hint">
          Procedural motion evaluated at t — replaces keyframe bloat (e.g. one <code>orbit</code> rule = 100s of keys).
        </div>
      )}
      {drivers.map((d, i) => (
        <div key={i} className="track-item">
          <span>
            {d.type}
            {d.type === 'spin' && ` ${d.axis} ${d.speed}rad/s`}
            {d.type === 'orbit' && ` r=${d.radius} @${d.speed}`}
            {d.type === 'oscillate' && ` ${d.prop}.${d.axis} amp=${d.amp} f=${d.freq}`}
            {d.type === 'bounce' && ` amp=${d.amp} f=${d.freq}`}
          </span>
          <span className="track-count" />
          <button
            className="mini-btn"
            title="Remove driver"
            onClick={() => {
              pushUndo()
              updateObject(obj.id, { drivers: drivers.filter((_, j) => j !== i) })
            }}
          >
            −
          </button>
        </div>
      ))}
      <div className="check-row">
        {DRIVER_TEMPLATES.map((tpl) => (
          <button
            key={tpl.label}
            className="mini-btn"
            title="Add driver"
            onClick={() => {
              pushUndo()
              updateObject(obj.id, { drivers: [...drivers, tpl.make()] })
            }}
          >
            {tpl.label}
          </button>
        ))}
      </div>
    </Section>
  )
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function hasKey(track: Track | undefined, time: number): boolean {
  return findKeyframeIndex(unwrapTrack(track).keyframes, time) >= 0
}

function focalOf(fovDeg: number): number {
  return Math.round((18 / Math.tan((fovDeg * Math.PI) / 360)) * 10) / 10
}

function fovOf(mm: number): number {
  return Math.round(((2 * Math.atan(18 / mm) * 180) / Math.PI) * 100) / 100
}
