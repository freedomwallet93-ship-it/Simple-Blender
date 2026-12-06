/**
 * SceneJsonPanel.tsx — the "Load / Export Scene JSON" modal.
 *
 * This is the AI-agent-facing surface: paste or load any scene.json,
 * validate it against the schema, and apply it to the live scene.
 * Conversely, export the current scene for an agent to mutate.
 */

import { useEffect, useRef, useState } from 'react'
import { parseScene } from '../schema/sceneSchema'
import { exportSceneText, useStudio } from '../store'
import { Button } from './ui'

const TEMPLATES = ['character-showcase.json', 'orbital-cubes.json', 'neon-showcase.json']

export function SceneJsonPanel({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState(() => exportSceneText())
  const [errors, setErrors] = useState<{ path: string; message: string }[]>([])
  const [status, setStatus] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)

  // refresh when the scene changes underneath (light live-sync)
  useEffect(() => {
    const unsub = useStudio.subscribe((s, prev) => {
      if (s.sceneEpoch !== prev.sceneEpoch && document.activeElement !== taRef.current) {
        setText(exportSceneText())
      }
    })
    return unsub
  }, [])

  const apply = () => {
    const result = parseScene(text)
    if (!result.ok) {
      setErrors(result.errors)
      setStatus(null)
      return
    }
    setErrors([])
    const applied = useStudio.getState().setScene(result.scene!, { resetUndo: false })
    if (applied.ok) {
      setStatus('✓ Scene applied')
      setTimeout(() => setStatus(null), 2000)
    } else {
      setErrors(applied.errors)
    }
  }

  const format = () => {
    try {
      setText(JSON.stringify(JSON.parse(text), null, 2))
      setStatus('✓ Formatted')
      setTimeout(() => setStatus(null), 1500)
    } catch (e) {
      setErrors([{ path: '', message: `Invalid JSON: ${(e as Error).message}` }])
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('✓ Copied to clipboard')
      setTimeout(() => setStatus(null), 1500)
    } catch {
      taRef.current?.select()
      setStatus('Selected — press Ctrl+C')
    }
  }

  const download = () => {
    const blob = new Blob([text], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'scene.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }

  const loadTemplate = async (file: string) => {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}templates/${file}`)
      setText(JSON.stringify(await res.json(), null, 2))
      setErrors([])
      setStatus(`✓ Loaded template ${file}`)
    } catch (e) {
      setErrors([{ path: '', message: `Failed to fetch template: ${(e as Error).message}` }])
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-json">
        <div className="modal-header">
          <h2>scene.json — Load / Export</h2>
          <div className="modal-header-actions">
            <Button onClick={() => fileRef.current?.click()}>Load file…</Button>
            <Button onClick={() => loadTemplate(TEMPLATES[0])}>Demo: Character</Button>
            <Button onClick={() => loadTemplate(TEMPLATES[1])}>Demo: Cubes</Button>
            <Button onClick={() => loadTemplate(TEMPLATES[2])}>Demo: Neon</Button>
            <button className="modal-close" onClick={onClose} title="Close (Esc)">
              ✕
            </button>
          </div>
        </div>

        <textarea
          ref={taRef}
          className="json-editor"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'{\n  "version": 1,\n  "camera": { "position": [7,5,9], "target": [0,0,0] },\n  "objects": []\n}'}
        />

        {errors.length > 0 && (
          <div className="json-errors">
            <div className="json-errors-title">Validation failed ({errors.length})</div>
            <ul>
              {errors.slice(0, 12).map((e, i) => (
                <li key={i}>
                  <code>{e.path || '(root)'}</code> — {e.message}
                </li>
              ))}
              {errors.length > 12 && <li>… and {errors.length - 12} more</li>}
            </ul>
          </div>
        )}

        <div className="modal-footer">
          <span className="modal-status">{status}</span>
          <div className="modal-footer-actions">
            <Button onClick={format}>Format</Button>
            <Button onClick={copy}>Copy</Button>
            <Button onClick={download}>Download</Button>
            <Button variant="primary" onClick={apply}>
              Validate & Apply
            </Button>
          </div>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0]
            if (f) setText(await f.text())
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}
