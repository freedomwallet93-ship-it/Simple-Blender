/**
 * Timeline.tsx — bottom dock: transport controls, frame scrubber with
 * keyframe diamonds per channel, FPS / duration controls and Auto-Key.
 */

import type { Keyframe, ObjectConfig } from '../schema/sceneSchema'
import { findKeyframeIndex } from '../engine/animation'
import { getDuration, getFps, getTotalFrames, toggleObjectKeyframe, useStudio, type ObjectChannel } from '../store'
import { Button, NumberInput, SelectInput } from './ui'

const CHANNELS: { key: ObjectChannel; label: string; cls: string }[] = [
  { key: 'position', label: 'Loc', cls: 'ch-loc' },
  { key: 'rotation', label: 'Rot', cls: 'ch-rot' },
  { key: 'scale', label: 'Scl', cls: 'ch-scl' },
  { key: 'opacity', label: 'Opa', cls: 'ch-opa' },
]

export function Timeline() {
  const time = useStudio((s) => s.time)
  const playing = useStudio((s) => s.playing)
  const fps = useStudio((s) => s.scene.settings?.fps ?? 30)
  const duration = useStudio((s) => s.scene.settings?.duration ?? 5)
  const autoKey = useStudio((s) => s.autoKey)
  const selectedId = useStudio((s) => s.selectedId)
  const scene = useStudio((s) => s.scene)

  const setTime = useStudio((s) => s.setTime)
  const setFrame = useStudio((s) => s.setFrame)
  const togglePlaying = useStudio((s) => s.togglePlaying)
  const setPlaying = useStudio((s) => s.setPlaying)
  const setAutoKey = useStudio((s) => s.setAutoKey)
  const updateSettings = useStudio((s) => s.updateSettings)

  const totalFrames = getTotalFrames()
  const frame = Math.min(totalFrames, Math.round(time * fps))

  const selectedObj: ObjectConfig | null = selectedId ? scene.objects.find((o) => o.id === selectedId) ?? null : null
  const tracks = selectedObj?.animation ?? {}

  const stepFrame = (dir: number) => {
    setPlaying(false)
    setFrame(Math.min(totalFrames, Math.max(0, frame + dir)))
  }

  const pct = (t: number) => `${(t / Math.max(0.001, duration)) * 100}%`

  return (
    <div className="timeline">
      <div className="timeline-toolbar">
        <div className="transport">
          <Button title="Jump to start (frame 0)" onClick={() => { setPlaying(false); setFrame(0) }}>
            ⏮
          </Button>
          <Button title="Previous frame" onClick={() => stepFrame(-1)}>
            ◀
          </Button>
          <Button title="Play / Pause (Space)" active={playing} variant="primary" onClick={togglePlaying}>
            {playing ? '⏸ Pause' : '▶ Play'}
          </Button>
          <Button title="Next frame" onClick={() => stepFrame(1)}>
            ▶
          </Button>
          <Button title="Jump to end" onClick={() => { setPlaying(false); setFrame(totalFrames) }}>
            ⏭
          </Button>
        </div>

        <div className="frame-readout">
          <span className="mono">F</span>
          <NumberInput
            value={frame}
            step={1}
            min={0}
            max={totalFrames}
            onChange={(v) => { setPlaying(false); setFrame(Math.round(v)) }}
            onCommitStart={() => setPlaying(false)}
          />
          <span className="mono dim">/ {totalFrames}</span>
          <span className="mono dim">{time.toFixed(3)}s</span>
        </div>

        <div className="timeline-settings">
          <SelectInput
            label="FPS"
            value={String(fps)}
            onChange={(v) => updateSettings({ fps: parseInt(v, 10) })}
            options={[
              { value: '24', label: '24' },
              { value: '30', label: '30' },
              { value: '60', label: '60' },
            ]}
          />
          <NumberInput label="Dur" value={duration} step={0.5} min={0.1} onChange={(v) => updateSettings({ duration: v })} />
          <Button
            title="Auto-Key: keyframe the active channel automatically while transforming"
            active={autoKey}
            variant={autoKey ? 'primary' : undefined}
            onClick={() => setAutoKey(!autoKey)}
          >
            ◆ Auto-Key
          </Button>
        </div>
      </div>

      <div className="timeline-tracks">
        {/* ruler */}
        <div className="track-row ruler-row">
          <div className="track-label">{selectedObj ? (selectedObj.name ?? selectedObj.id) : 'scene'}</div>
          <div className="track-lane ruler">
            {Array.from({ length: Math.ceil(duration) + 1 }, (_, s) => (
              <span key={s} className="ruler-tick" style={{ left: pct(s) }}>
                {s}s
              </span>
            ))}
          </div>
        </div>

        {/* per-channel keyframe rows */}
        {CHANNELS.map((ch) => {
          const track = tracks[ch.key] as Keyframe[] | undefined
          const hasTrack = !!track && track.length > 0
          return (
            <div key={ch.key} className="track-row">
              <div className={`track-label ${ch.cls}`}>
                {selectedObj ? (
                  <button
                    className="track-toggle"
                    title={`Add/remove ${ch.key} keyframe at current time`}
                    onClick={() => toggleObjectKeyframe(selectedObj.id, ch.key)}
                  >
                    {findKeyframeIndex(track, time) >= 0 ? '◆' : '◇'} {ch.label}
                  </button>
                ) : (
                  ch.label
                )}
              </div>
              <div className={`track-lane ${hasTrack ? 'has-track' : ''}`}>
                {track?.map((k, i) => (
                  <span
                    key={i}
                    className={`diamond ${findKeyframeIndex([k], time) >= 0 ? 'current' : ''}`}
                    style={{ left: pct(k.time) }}
                    title={`${ch.key} @ ${k.time.toFixed(3)}s`}
                    onClick={(e) => {
                      if (e.altKey || e.ctrlKey) {
                        if (selectedObj) useStudio.getState().removeKeyframe(selectedObj.id, ch.key, k.time)
                      } else {
                        setPlaying(false)
                        setTime(k.time)
                      }
                    }}
                  />
                ))}
              </div>
            </div>
          )
        })}

        {/* scrubber */}
        <div className="track-row scrub-row">
          <div className="track-label">Playhead</div>
          <div className="track-lane">
            <input
              className="scrubber"
              type="range"
              min={0}
              max={totalFrames}
              step={1}
              value={frame}
              onChange={(e) => {
                setPlaying(false)
                setFrame(parseInt(e.target.value, 10))
              }}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
