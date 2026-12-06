/**
 * Toolbar.tsx — top bar: file operations (load/export scene JSON, demos),
 * primitive creation, gizmo modes, lighting presets, JSON editor and
 * the render dialog trigger.
 */

import { useRef, useState } from 'react'
import type { ObjectConfig, SceneJSON } from '../schema/sceneSchema'
import { useStudio } from '../store'
import { Button } from './ui'

interface ToolbarProps {
  onOpenJson: () => void
  onOpenRender: () => void
}

const ADD_MENU: { type: ObjectConfig['type']; label: string; icon: string; patch?: Partial<ObjectConfig> }[] = [
  { type: 'box', label: 'Cube', icon: '◼', patch: { position: [0, 0.5, 0] } },
  { type: 'sphere', label: 'Sphere', icon: '●', patch: { position: [0, 0.5, 0] } },
  { type: 'cylinder', label: 'Cylinder', icon: '⬮', patch: { position: [0, 0.5, 0] } },
  { type: 'cone', label: 'Cone', icon: '▲', patch: { position: [0, 0.5, 0] } },
  { type: 'torus', label: 'Torus', icon: '◎', patch: { position: [0, 0.5, 0] } },
  { type: 'plane', label: 'Plane', icon: '▭', patch: { position: [0, 0, 0], scale: [8, 8, 1], rotation: [-Math.PI / 2, 0, 0], material: { color: '#2a2a31', roughness: 0.9 } } },
  { type: 'text', label: '3D Text', icon: 'T', patch: { position: [0, 1, 0], geometry: { text: 'HELLO', size: 1 }, material: { color: '#ff7a1a' } } },
]

const TEMPLATES = [
  { file: 'character-showcase.json', label: '◈ Character Showcase (new)' },
  { file: 'orbital-cubes.json', label: '◈ Orbital Cubes (demo)' },
  { file: 'neon-showcase.json', label: '◈ Neon Showcase (demo)' },
]

export function Toolbar({ onOpenJson, onOpenRender }: ToolbarProps) {
  const gizmoMode = useStudio((s) => s.gizmoMode)
  const setGizmoMode = useStudio((s) => s.setGizmoMode)
  const showGrid = useStudio((s) => s.showGrid)
  const setShowGrid = useStudio((s) => s.setShowGrid)
  const lighting = useStudio((s) => s.scene.settings?.lighting ?? 'studio')
  const setLightingPreset = useStudio((s) => s.setLightingPreset)
  const addObject = useStudio((s) => s.addObject)
  const newScene = useStudio((s) => s.newScene)
  const loadSceneText = useStudio((s) => s.loadSceneText)
  const undo = useStudio((s) => s.undo)
  const redo = useStudio((s) => s.redo)

  const [addOpen, setAddOpen] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const flash = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(null), 2600)
  }

  const exportJson = () => {
    const text = JSON.stringify(useStudio.getState().scene, null, 2)
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(useStudio.getState().scene.name ?? 'scene').replace(/\s+/g, '-').toLowerCase()}.scene.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
    flash('scene.json exported ✓')
  }

  const onFile = async (file: File) => {
    try {
      const text = await file.text()
      const result = loadSceneText(text)
      if (result.ok) flash(`Loaded ${file.name} ✓`)
      else flash(`Invalid scene: ${result.errors[0]?.message ?? 'unknown error'}`)
    } catch (e) {
      flash(`Failed to read file: ${(e as Error).message}`)
    }
  }

  const loadTemplate = async (file: string) => {
    try {
      const base = import.meta.env.BASE_URL
      const res = await fetch(`${base}templates/${file}`)
      const data = (await res.json()) as SceneJSON
      const result = useStudio.getState().setScene(data, { resetUndo: true })
      if (result.ok) flash(`Template "${file}" loaded ✓`)
      else flash(`Template invalid: ${result.errors[0]?.message}`)
    } catch (e) {
      flash(`Template load failed: ${(e as Error).message}`)
    } finally {
      setTemplateOpen(false)
    }
  }

  const addModelByUrl = () => {
    const url = window.prompt('URL of a .glb / .gltf model:')
    if (!url) return
    const id = addObject({ type: 'gltf', name: url.split('/').pop() ?? 'Model', src: url, position: [0, 0.5, 0] })
    flash(`Loading model into "${id}"…`)
  }

  return (
    <header className="toolbar">
      <div className="brand">
        <span className="brand-mark">◈</span>
        <span className="brand-name">
          Simple Blender <em>Studio</em>
        </span>
      </div>

      <div className="toolbar-group">
        <Button title="New scene" onClick={() => { if (window.confirm('Start a new scene? Unsaved changes are kept in undo history.')) newScene() }}>
          New
        </Button>
        <Button title="Load a scene.json file" onClick={() => fileRef.current?.click()}>
          Load JSON
        </Button>
        <Button title="Export the current scene as scene.json (Ctrl+S)" onClick={exportJson}>
          Export JSON
        </Button>
        <div className="menu-anchor">
          <Button active={templateOpen} onClick={() => { setTemplateOpen(!templateOpen); setAddOpen(false) }}>
            Demos ▾
          </Button>
          {templateOpen && (
            <div className="dropdown">
              {TEMPLATES.map((t) => (
                <button key={t.file} className="dropdown-item" onClick={() => loadTemplate(t.file)}>
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) onFile(f)
            e.target.value = ''
          }}
        />
      </div>

      <div className="toolbar-sep" />

      <div className="toolbar-group">
        <div className="menu-anchor">
          <Button active={addOpen} onClick={() => { setAddOpen(!addOpen); setTemplateOpen(false) }}>
            ＋ Add ▾
          </Button>
          {addOpen && (
            <div className="dropdown">
              {ADD_MENU.map((item) => (
                <button
                  key={item.type}
                  className="dropdown-item"
                  onClick={() => {
                    addObject({ type: item.type, name: item.label, ...(item.patch ?? {}) })
                    setAddOpen(false)
                  }}
                >
                  <span className="dd-icon">{item.icon}</span> {item.label}
                </button>
              ))}
              <div className="dropdown-sep" />
              <button
                className="dropdown-item"
                onClick={() => {
                  addModelByUrl()
                  setAddOpen(false)
                }}
              >
                <span className="dd-icon">⬡</span> Load GLB / GLTF URL…
              </button>
            </div>
          )}
        </div>

        <div className="segmented" title="Transform gizmo mode (G / R / S)">
          <button className={gizmoMode === 'translate' ? 'active' : ''} onClick={() => setGizmoMode('translate')} title="Move (G)">
            Move
          </button>
          <button className={gizmoMode === 'rotate' ? 'active' : ''} onClick={() => setGizmoMode('rotate')} title="Rotate (R)">
            Rotate
          </button>
          <button className={gizmoMode === 'scale' ? 'active' : ''} onClick={() => setGizmoMode('scale')} title="Scale (S)">
            Scale
          </button>
        </div>

        <Button title="Toggle grid" active={showGrid} onClick={() => setShowGrid(!showGrid)}>
          Grid
        </Button>
        <Button title="Undo (Ctrl+Z)" onClick={undo}>
          ↶
        </Button>
        <Button title="Redo (Ctrl+Shift+Z)" onClick={redo}>
          ↷
        </Button>
      </div>

      <div className="toolbar-spacer" />

      <div className="toolbar-group">
        <label className="lighting-select" title="Lighting preset (baked into scene.json)">
          ☀
          <select value={lighting} onChange={(e) => setLightingPreset(e.target.value as any)}>
            <option value="studio">Studio</option>
            <option value="sunset">Sunset</option>
            <option value="cyberpunk">Cyberpunk</option>
            <option value="flat">Flat</option>
          </select>
        </label>
        <Button title="View / edit the declarative scene.json" onClick={onOpenJson}>
          {'{ }'} Scene JSON
        </Button>
        <Button title="Render the animation to MP4 / WebM" variant="primary" onClick={onOpenRender}>
          ⬇ Render Video
        </Button>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </header>
  )
}
