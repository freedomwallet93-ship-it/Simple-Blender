/**
 * App.tsx — application shell: toolbar / outliner / viewport / properties /
 * timeline layout, global keyboard shortcuts and modal management.
 */

import { useEffect, useState } from 'react'
import { Toolbar } from './components/Toolbar'
import { Outliner } from './components/Outliner'
import { Viewport } from './components/Viewport'
import { Properties } from './components/Properties'
import { Timeline } from './components/Timeline'
import { SceneJsonPanel } from './components/SceneJsonPanel'
import { RenderDialog } from './components/RenderDialog'
import { exportSceneText, getState, useStudio } from './store'

function isTypingTarget(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null
  if (!t) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

export default function App() {
  const [jsonOpen, setJsonOpen] = useState(false)
  const [renderOpen, setRenderOpen] = useState(false)

  /* global shortcuts */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = getState()
      const typing = isTypingTarget(e)

      // Escape closes modals
      if (e.key === 'Escape') {
        setJsonOpen(false)
        setRenderOpen(false)
        return
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (typing) return
        e.preventDefault()
        if (e.shiftKey) st.redo()
        else st.undo()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        if (typing) return
        e.preventDefault()
        st.redo()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        downloadScene()
        return
      }

      if (typing || e.ctrlKey || e.metaKey || e.altKey) return

      switch (e.key.toLowerCase()) {
        case ' ':
          e.preventDefault()
          st.togglePlaying()
          break
        case 'g':
          st.setGizmoMode('translate')
          break
        case 'r':
          st.setGizmoMode('rotate')
          break
        case 's':
          st.setGizmoMode('scale')
          break
        case 'delete':
        case 'backspace':
          if (st.selectedId) {
            e.preventDefault()
            st.removeObject(st.selectedId)
          }
          break
        case 'a':
          if (e.shiftKey) {
            /* select-all reserved */
          }
          break
        case 'home':
          st.setPlaying(false)
          st.setTime(0)
          break
        case 'end':
          st.setPlaying(false)
          st.setTime(st.scene.settings?.duration ?? 5)
          break
        case 'pageup':
          st.setPlaying(false)
          st.setFrame(Math.min(Math.round((st.scene.settings?.duration ?? 5) * (st.scene.settings?.fps ?? 30)), Math.round(st.time * (st.scene.settings?.fps ?? 30)) + 10))
          break
        case 'pagedown':
          st.setPlaying(false)
          st.setFrame(Math.max(0, Math.round(st.time * (st.scene.settings?.fps ?? 30)) - 10))
          break
        case 'j':
          st.setGizmoDragging(false)
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="app">
      <Toolbar onOpenJson={() => setJsonOpen(true)} onOpenRender={() => setRenderOpen(true)} />
      <div className="app-main">
        <Outliner />
        <Viewport />
        <Properties />
      </div>
      <Timeline />
      {jsonOpen && <SceneJsonPanel onClose={() => setJsonOpen(false)} />}
      {renderOpen && <RenderDialog onClose={() => setRenderOpen(false)} />}
    </div>
  )
}

function downloadScene() {
  const text = exportSceneText()
  const blob = new Blob([text], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'scene.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
