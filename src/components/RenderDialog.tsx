/**
 * RenderDialog.tsx — render settings + progress + result preview.
 *
 * Runs the deterministic frame-by-frame renderer (src/engine/renderer.ts)
 * in-page and offers the resulting .mp4 / .webm for download.
 */

import { useEffect, useRef, useState } from 'react'
import { renderVideo, type RenderProgress, type RenderVideoResult, type VideoFormat } from '../engine/renderer'
import { useStudio } from '../store'
import { Button, NumberInput, Section, SelectInput } from './ui'

export function RenderDialog({ onClose }: { onClose: () => void }) {
  const settings = useStudio((s) => s.scene.settings)
  const sceneName = useStudio((s) => s.scene.name)

  const [width, setWidth] = useState(settings?.width ?? 1280)
  const [height, setHeight] = useState(settings?.height ?? 720)
  const [fps, setFps] = useState(settings?.fps ?? 30)
  const [format, setFormat] = useState<VideoFormat>('mp4')
  const [bitrate, setBitrate] = useState(8)

  const [progress, setProgress] = useState<RenderProgress | null>(null)
  const [result, setResult] = useState<RenderVideoResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rendering, setRendering] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  const start = async () => {
    setRendering(true)
    setError(null)
    setResult(null)
    setProgress({ frame: 0, total: 1, percent: 0, phase: 'setup' })
    const ac = new AbortController()
    abortRef.current = ac

    const res = await renderVideo({
      width,
      height,
      fps,
      format,
      bitrate: bitrate * 1_000_000,
      signal: ac.signal,
      download: false,
      onProgress: setProgress,
    })

    setRendering(false)
    if (!res.ok) setError(res.error ?? 'Render failed')
    else setResult(res)
  }

  const cancel = () => {
    abortRef.current?.abort()
    setRendering(false)
  }

  const total = progress?.total ?? 0

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !rendering && onClose()}>
      <div className="modal modal-render">
        <div className="modal-header">
          <h2>Render Video — {(sceneName ?? 'scene').replace(/\s+/g, '-').toLowerCase()}.…</h2>
          <button className="modal-close" onClick={onClose} disabled={rendering} title="Close">
            ✕
          </button>
        </div>

        {!result && (
          <div className="render-settings">
            <Section title="Output">
              <div className="grid2">
                <NumberInput label="Width" value={width} step={2} min={16} onChange={(v) => setWidth(Math.round(v))} />
                <NumberInput label="Height" value={height} step={2} min={16} onChange={(v) => setHeight(Math.round(v))} />
              </div>
              <div className="grid2">
                <NumberInput label="FPS" value={fps} step={1} min={1} max={120} onChange={(v) => setFps(Math.round(v))} />
                <SelectInput
                  label="Format"
                  value={format}
                  onChange={(v) => setFormat(v as VideoFormat)}
                  options={[
                    { value: 'mp4', label: 'MP4 (H.264)' },
                    { value: 'webm', label: 'WebM (VP8/9)' },
                  ]}
                />
              </div>
              <div className="field-row">
                <span className="field-label">Bitrate</span>
                <SelectInput
                  value={String(bitrate)}
                  onChange={(v) => setBitrate(parseInt(v, 10))}
                  options={[
                    { value: '4', label: '4 Mbps (fast)' },
                    { value: '8', label: '8 Mbps (default)' },
                    { value: '16', label: '16 Mbps (high)' },
                    { value: '32', label: '32 Mbps (max)' },
                  ]}
                />
              </div>
              <div className="hint">
                Rendering is deterministic: every frame is sampled at a fixed t = frame / fps, so slow PCs never produce dropped
                frames.
              </div>
            </Section>
          </div>
        )}

        {(rendering || progress) && (
          <div className="render-progress">
            <div className="progress-meta">
              <span>
                {progress?.phase ?? 'setup'} — frame {progress?.frame ?? 0} / {total}
              </span>
              <span>{progress?.percent ?? 0}%</span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${progress?.percent ?? 0}%` }} />
            </div>
          </div>
        )}

        {error && <div className="render-error">⚠ {error}</div>}

        {result?.ok && result.url && (
          <div className="render-result">
            <video src={result.url} controls autoPlay loop muted />
            <div className="render-result-meta">
              <span>
                {result.filename} · {result.width}×{result.height} · {result.fps} fps · {result.frames} frames ·{' '}
                {(result.elapsedMs! / 1000).toFixed(1)}s
              </span>
              <span className="dim">codec: {result.codec}</span>
            </div>
            <div className="modal-footer-actions">
              <Button onClick={() => setResult(null)}>Render again</Button>
              <a className="btn btn-primary" href={result.url} download={result.filename}>
                ⬇ Download {format.toUpperCase()}
              </a>
            </div>
          </div>
        )}

        <div className="modal-footer">
          <span className="modal-status">{result?.ok ? '✓ Render complete' : ''}</span>
          <div className="modal-footer-actions">
            {rendering ? (
              <Button variant="danger" onClick={cancel}>
                Cancel
              </Button>
            ) : (
              <Button variant="primary" onClick={start}>
                {result ? '↻ Render again' : '▶ Start render'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
