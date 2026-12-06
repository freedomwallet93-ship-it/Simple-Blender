/**
 * Outliner.tsx — left panel: scene hierarchy list with visibility,
 * selection, duplication and deletion.
 */

import { useStudio } from '../store'
import type { ObjectConfig } from '../schema/sceneSchema'

const TYPE_ICONS: Record<string, string> = {
  box: '◼',
  sphere: '●',
  cylinder: '⬮',
  cone: '▲',
  plane: '▭',
  torus: '◎',
  text: 'T',
  gltf: '⬡',
}

export function Outliner() {
  const objects = useStudio((s) => s.scene.objects)
  const sceneName = useStudio((s) => s.scene.name)
  const selectedId = useStudio((s) => s.selectedId)
  const select = useStudio((s) => s.select)
  const updateObject = useStudio((s) => s.updateObject)
  const removeObject = useStudio((s) => s.removeObject)
  const duplicateObject = useStudio((s) => s.duplicateObject)

  // top-level first, then children by parent
  const roots = objects.filter((o) => !o.parent || !objects.some((p) => p.id === o.parent))
  const childrenOf = (id: string) => objects.filter((o) => o.parent === id)

  const renderItem = (obj: ObjectConfig, depth: number) => (
    <div key={obj.id}>
      <div
        className={`outliner-item ${selectedId === obj.id ? 'selected' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => select(obj.id)}
      >
        <button
          className="icon-btn"
          title={obj.visible === false ? 'Show' : 'Hide'}
          onClick={(e) => {
            e.stopPropagation()
            updateObject(obj.id, { visible: obj.visible === false })
          }}
        >
          {obj.visible === false ? '🚫' : '👁'}
        </button>
        <span className="outliner-type">{TYPE_ICONS[obj.type] ?? '◼'}</span>
        <span className="outliner-name">{obj.name ?? obj.id}</span>
        {obj.animation && Object.keys(obj.animation).length > 0 && <span className="badge-anim" title="has animation">◆</span>}
        <span className="outliner-actions">
          <button
            className="icon-btn"
            title="Duplicate"
            onClick={(e) => {
              e.stopPropagation()
              duplicateObject(obj.id)
            }}
          >
            ⧉
          </button>
          <button
            className="icon-btn danger"
            title="Delete"
            onClick={(e) => {
              e.stopPropagation()
              removeObject(obj.id)
            }}
          >
            ✕
          </button>
        </span>
      </div>
      {childrenOf(obj.id).map((c) => renderItem(c, depth + 1))}
    </div>
  )

  return (
    <div className="panel outliner">
      <div className="panel-title">
        Outliner
        <span className="panel-subtitle">{sceneName ?? 'scene'}</span>
      </div>
      <div className="outliner-list">
        <div
          className={`outliner-item scene-item ${selectedId === null ? 'selected' : ''}`}
          onClick={() => select(null)}
        >
          <span className="outliner-type">🎬</span>
          <span className="outliner-name">Scene / Camera</span>
        </div>
        {roots.length === 0 && <div className="empty-hint">No objects — add one from the toolbar.</div>}
        {roots.map((o) => renderItem(o, 0))}
      </div>
      <div className="outliner-footer">{objects.length} object(s)</div>
    </div>
  )
}
