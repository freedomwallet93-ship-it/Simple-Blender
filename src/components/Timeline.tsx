/**
 * Timeline.tsx — bottom dock: transport controls, frame scrubber with
 * keyframe diamonds per channel, FPS / duration controls and Auto-Key.
 */

import type { ObjectConfig, Track } from '../schema/sceneSchema'
import { unwrapTrack } from '../schema/sceneSchema'
import { findKeyframeIndex, trackHasKeys } from '../engine/animation'
import { getTotalFrames, toggleObjectKeyframe, useStudio, type ObjectChannel } from '../store'
import { Button, NumberInput, SelectInput } from './ui'

const BASE_CHANNELS: { key: ObjectChannel; label: string; cls: string }[] = [
  { key: 'position', label: 'Loc', cls: 'ch-loc' },
  { key: 'rotation', label: 'Rot', cls: 'ch-rot' },
  { key: 'scale', label: 'Scl', cls: 'ch-scl' },
  { key: 'opacity', label: 'Opa', cls: 'ch-opa' },
  { key: 'progress', label: 'Prv', cls: 'ch-opa' },
  { key: 'ghost', label: 'Gho', cls: 'ch-scl' },
  { key: 'clip', label: 'Clp', cls: 'ch-rot' },
]

const CHANNEL_LABELS: Record<string, string> = {
  position: 'Loc',
  rotation: 'Rot',
  scale: 'Scl',
  opacity: 'Opa',
  progress: 'Prv',
  ghost: 'Gho',
  clip: 'Clp',
}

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
  // always show the 4 transform channels; extra channels (progress/ghost/clip) only when used
  const alwaysShow: ObjectChannel[] = ['position', 'rotation', 'scale', 'opacity']
  const activeChannels = BASE_CHANNELS.filter((ch) => alwaysShow.includes(ch.key) || trackHasKeys((tracks as Record<string, Track | undefined>)[ch.key]))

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

        {/* per-channel keyframe rows (base channels + any extra channels present) */}
        {activeChannels.map((ch) => {
          const unwrapped = unwrapTrack((tracks as Record<string, Track | undefined>)[ch.key])
          const track = unwrapped.keyframes
          const hasTrack = track.length > 0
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
                    {unwrapped.loop ? ' ∞' : ''}
                  </button>
                ) : (
                  ch.label
                )}
              </div>
              <div className={`track-lane ${hasTrack ? 'has-track' : ''}`}>
                {track.map((k, i) => (
                  <span
                    key={i}
                    className={`diamond ${Math.abs(k.time - time) < 1e-4 ? 'current' : ''}`}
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
