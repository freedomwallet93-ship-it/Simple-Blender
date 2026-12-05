# ◈ Simple Blender Studio

**A complete, lightweight, browser-based 3D Animation & Rendering Studio — zero install, no Blender needed, built for both humans and AI agents.**

Runs entirely in the browser on Vite + React + TypeScript + Three.js (`@react-three/fiber` + `@react-three/drei`) with hardware-accelerated WebGL rendering. The whole 3D world — meshes, glTF models, PBR materials, lights, cameras and keyframe animations — is described by one declarative **`scene.json`** document that any AI agent can generate, validate and animate programmatically through **`window.StudioAPI`**, then render to **MP4/WebM** client-side or headlessly from the CLI.

---

## ✨ Features

| Area | What you get |
| --- | --- |
| **3D Viewport** | Orbit / pan / zoom, translate-rotate-scale gizmos, infinite grid, nav cube, real-time shadows, 4 lighting presets (Studio, Sunset, Cyberpunk, Flat) |
| **Primitives** | Cube, Sphere, Cylinder, Cone, Torus, Plane, 3D Text (bundled font — works offline), plus drag-and-drop or URL loading of `.glb` / `.gltf` models |
| **scene.json engine** | Strict, documented schema with path-level validation errors; Load/Export panel; 2 ready-to-play demo templates |
| **AI-first API** | `window.StudioAPI` — `loadScene`, `addObject`, `addKeyframe`, `setCamera`, `renderVideo`, … for Playwright/Puppeteer agents |
| **Timeline** | Play/pause, frame scrubber, keyframe diamonds per channel, FPS selector (24/30/60), duration control, Auto-Key |
| **Interpolation** | Linear, bezier (smoothstep) and step (hard cut) easing per keyframe |
| **Camera cuts** | Hard cuts at arbitrary times + continuous camera position/target/fov tracks |
| **Outliner & Properties** | Scene hierarchy with visibility/duplicate/delete; exact numeric transforms, PBR material controls, per-channel keyframe toggles |
| **Video rendering** | Deterministic frame-by-frame loop (`t = frame / fps` — no dropped frames on slow PCs) → WebCodecs + `mp4-muxer`/`webm-muxer`, MediaRecorder fallback |
| **Headless CLI** | `node scripts/headless-render.mjs scene.json -o out.mp4` — renders any scene from the command line / CI without opening a window |
| **Undo/Redo** | `Ctrl+Z` / `Ctrl+Shift+Z` history on every mutation |

---

## 🚀 Quick start

```bash
npm install          # install dependencies
npm run dev          # http://localhost:5173  (hot reload)
npm run build        # typecheck + production build → dist/
npm run preview      # serve dist/ on http://localhost:4173
npm test             # unit tests (schema validation + keyframe sampling)
```

No global toolchain needed beyond Node 18+. The app itself requires **zero installation for end users** — it is a static site.

---

## 📦 Repository structure

```
├── index.html                  # entry page
├── public/templates/           # ready-to-play demo scene.json animations
│   ├── orbital-cubes.json
│   └── neon-showcase.json
├── scripts/
│   ├── headless-render.mjs     # Playwright CLI renderer (scene.json → video)
│   ├── generate-templates.mjs  # regenerates the demo templates
│   └── test-engine.mjs         # unit tests for schema + animation math
└── src/
    ├── components/             # UI: Viewport, Toolbar, Outliner, Properties,
    │                           #     Timeline, SceneJsonPanel, RenderDialog
    ├── engine/                 # the JSON-driven core
    │   ├── buildSceneGraph.ts  # SceneJSON → three.js scene + applyTime(t)
    │   ├── createObject3D.ts   # ObjectConfig → Object3D (primitives/text/glTF)
    │   ├── animation.ts        # keyframe sampling & interpolation (pure)
    │   ├── renderer.ts         # deterministic frame-by-frame video renderer
    │   ├── lights.ts           # lighting presets & light rig builder
    │   ├── StudioAPI.ts        # window.StudioAPI implementation
    │   └── registry.ts         # id → Object3D bridge (React ⇄ imperative)
    ├── schema/sceneSchema.ts   # THE scene.json schema + validation
    └── store.ts                # zustand store (scene state, undo, playback)
```

---

## 🤖 `scene.json` — the declarative scene format

Everything is one JSON document. Validate it with `StudioAPI.validateScene(doc)` (or the **Scene JSON** panel) — errors come back with exact JSON paths so an agent can self-correct in a single pass.

### Top level

```jsonc
{
  "version": 1,                 // required, must be 1
  "name": "My Scene",           // optional
  "settings": {                 // optional
    "fps": 30,                  // 24 | 30 | 60 (any positive number)
    "duration": 8,              // seconds
    "width": 1280,              // render output px
    "height": 720,
    "background": "#101014",    // CSS color
    "lighting": "studio",       // studio | sunset | cyberpunk | flat
    "shadow": true,
    "fog": { "color": "#101014", "near": 20, "far": 90 }   // optional
  },
  "lights": [ /* optional explicit rig — see below */ ],
  "camera": { /* required — see below */ },
  "cameraCuts": [ /* optional hard cuts */ ],
  "objects": [ /* required array (may be empty) */ ]
}
```

### Objects

```jsonc
{
  "id": "hero",                 // required, unique
  "type": "box",                // box | sphere | cylinder | cone | plane | torus | text | gltf
  "name": "Hero Cube",          // outliner label (defaults to id)
  "parent": "group_id",         // optional hierarchy
  "position": [0, 1, 0],        // meters
  "rotation": [0, 1.5708, 0],   // Euler XYZ, radians
  "scale": [1, 1, 1],
  "visible": true,
  "castShadow": true,
  "receiveShadow": true,
  "geometry": { /* type-specific, all optional */ },
  "material": { /* PBR */ },
  "src": "https://…/model.glb", // required when type = "gltf"
  "animation": { /* keyframe tracks */ }
}
```

**Geometry params** (`geometry`):

| type | fields (defaults) |
| --- | --- |
| `box` | `width` (1), `height` (1), `depth` (1) |
| `sphere` | `radius` (0.5), `widthSegments` (32), `heightSegments` (16) |
| `cylinder` | `radiusTop` (0.5), `radiusBottom` (0.5), `height` (1), `radialSegments` (32) |
| `cone` | `radius` (0.5), `height` (1), `radialSegments` (32) |
| `plane` | `width` (1), `height` (1) — usually paired with `rotation: [-1.5708, 0, 0]` |
| `torus` | `radius` (0.5), `tube` (0.2), `tubularSegments` (16), `radialSegments` (48) |
| `text` | `text` ("Text"), `size` (1), `depth` (0.2), `bevel` (false) — bundled font, offline-safe |
| `gltf` | `src` required — `.glb`/`.gltf` URL (or blob: URL from drag-and-drop) |

**Material** (`material`, all optional):

```jsonc
{
  "color": "#c9c9c9",           // base color (CSS)
  "roughness": 0.55,            // 0..1
  "metalness": 0.0,             // 0..1
  "opacity": 1.0,               // 0..1 (<1 forces transparency)
  "transparent": false,
  "emissive": "#000000",        // glow color
  "emissiveIntensity": 1,
  "wireframe": false,
  "flatShading": false,
  "side": "front"               // front | back | double
}
```

### Keyframe animation

Attach tracks to any object. Times are **seconds** from the start; values are `[x,y,z]` for transforms and a number for opacity:

```jsonc
"animation": {
  "position": [
    { "time": 0,   "value": [0, 1, 0], "easing": "bezier" },
    { "time": 4,   "value": [3, 2, -1], "easing": "linear" },
    { "time": 8,   "value": [0, 1, 0] }
  ],
  "rotation": [{ "time": 0, "value": [0, 0, 0] }, { "time": 8, "value": [6.2832, 0, 0], "easing": "linear" }],
  "scale":    [{ "time": 0, "value": [1, 1, 1] }, { "time": 1, "value": [1.2, 1.2, 1.2], "easing": "bezier" }],
  "opacity":  [{ "time": 0, "value": 0 }, { "time": 2, "value": 1 }]
}
```

**Easing** (applies from that keyframe to the next):

- `linear` (default) — straight-line lerp
- `bezier` — smooth ease-in/out (smoothstep)
- `step` — hold until the next keyframe (hard cut)

Values outside the track clamp to the first/last keyframe. A channel with no track keeps the object's base transform.

### Camera + camera cuts

```jsonc
"camera": {
  "position": [7, 5, 9],
  "target": [0, 0.6, 0],        // look-at point
  "fov": 50,                    // degrees …
  "focalLength": 50,            // … or 36mm-sensor focal length
  "near": 0.1, "far": 1000,
  "animation": {                // continuous moves (optional)
    "position": [{ "time": 0, "value": [8, 4, 8] }, { "time": 8, "value": [-8, 4, 8], "easing": "bezier" }],
    "target":   [{ "time": 0, "value": [0, 1, 0] }],
    "fov":      [{ "time": 0, "value": 50 }, { "time": 4, "value": 35, "easing": "bezier" }]
  }
},
"cameraCuts": [                 // hard cuts (optional): snap instantly at time t
  { "time": 0,   "position": [7.5, 3.4, 7.5], "target": [0, 1, 0], "fov": 48 },
  { "time": 3,   "position": [0, 1.6, 6.4],   "target": [0, 1.1, 0], "fov": 38 },
  { "time": 5.5, "position": [3.5, 7.5, 3.5], "target": [0, 0.6, 0], "fov": 55 }
]
```

Before the first cut the base `camera` is used. Continuous tracks (if present) override per channel on top of the active cut.

### Lights

If `lights` is omitted, the preset from `settings.lighting` is used. The UI bakes the preset into `lights` when you pick it, so exported JSON is always self-contained:

```jsonc
"lights": [
  { "type": "ambient",     "color": "#ffffff", "intensity": 0.35 },
  { "type": "directional", "color": "#ffffff", "intensity": 2.6, "position": [6, 10, 6], "castShadow": true, "target": [0, 0, 0] },
  { "type": "point",       "color": "#ff2d95", "intensity": 60, "position": [-4.5, 3.5, 2.5], "distance": 40 },
  { "type": "spot",        "color": "#ffffff", "intensity": 60, "position": [0, 8, 4], "angle": 0.52, "penumbra": 0.35, "castShadow": true },
  { "type": "hemisphere",  "color": "#ffffff", "groundColor": "#8a8a8a", "intensity": 0.6 }
]
```

### Minimal scene

```json
{
  "version": 1,
  "name": "Hello",
  "camera": { "position": [6, 4, 8], "target": [0, 1, 0] },
  "objects": [
    { "id": "cube", "type": "box", "position": [0, 1, 0],
      "material": { "color": "#ff7a1a" },
      "animation": { "rotation": [
        { "time": 0, "value": [0, 0, 0] },
        { "time": 4, "value": [0, 6.2832, 0], "easing": "linear" }
      ] } }
  ]
}
```

Load it via the **Scene JSON** panel (toolbar), by drag-and-dropping the `.json` file onto the viewport, or programmatically (below).

---

## 🎛 `window.StudioAPI` reference

Installed on `window` before React mounts. Every method is safe to call from `page.evaluate()` in Playwright / Puppeteer or from the browser console.

### Scene I/O

| Method | Description |
| --- | --- |
| `loadScene(json)` | Validate + replace the whole scene. Returns `{ ok, errors: [{path, message}] }` |
| `loadSceneText(text)` | Same, from a JSON string |
| `getScene()` | Deep copy of the current scene document |
| `exportScene()` | Pretty-printed JSON string |
| `validateScene(json)` | Schema validation only (no side effects) |

### Objects

| Method | Description |
| --- | --- |
| `addObject(config)` | Add an object (`type` required, `id` auto-generated if missing) → returns id |
| `removeObject(id)` | Delete an object (children are re-parented to the root) |
| `updateObject(id, patch)` | Shallow-merge a patch (transform, material, geometry, …) |
| `duplicateObject(id)` | Clone with a new id → returns new id |
| `listObjects()` | `[{ id, type, name }]` |
| `select(id \| null)` | Select in the viewport (shows the gizmo) |

### Animation

| Method | Description |
| --- | --- |
| `addKeyframe(id, time, transform, channel?, easing?)` | Upsert a keyframe. `channel` defaults to `'position'`; also `'rotation' \| 'scale' \| 'opacity'` |
| `removeKeyframe(id, channel, time)` | Delete a keyframe at `time` |
| `addCameraKeyframe('position' \| 'target' \| 'fov', time, value)` | Key the camera |
| `clearAnimation(id)` | Remove all tracks of an object |

### Camera & playback

| Method | Description |
| --- | --- |
| `setCamera(position, target?)` | Move the camera (and orbit target) immediately |
| `setCameraFov(fov)` | Set vertical FOV in degrees |
| `play()` / `pause()` / `togglePlay()` | Transport |
| `seek(seconds)` / `seekFrame(n)` | Jump (pauses playback) |
| `getState()` | `{ time, frame, fps, duration, totalFrames, playing, selectedId, objectCount }` |

### Output

| Method | Description |
| --- | --- |
| `renderVideo(options)` | Deterministic render → `Promise<{ ok, blob, url, filename, codec, width, height, fps, frames, elapsedMs }>` |
| `renderVideoSerialized(options)` | Same but JSON-serializable with `base64` — **use this inside `page.evaluate`** |
| `screenshot()` | PNG data-URL of the current viewport |
| `ready` | Promise resolved after the first frame is drawn |

**`renderVideo` options:** `{ fps?, width?, height?, format?: 'mp4'|'webm', bitrate?, scene?, download?, signal?, onProgress?, trackProgress?, includeBase64? }`

### Playwright example

```js
import { chromium } from 'playwright'

const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto('https://your-site.example/')   // or http://localhost:5173
await page.waitForFunction(() => !!window.StudioAPI)
await page.evaluate(() => window.StudioAPI.ready)

// build a scene entirely from code
await page.evaluate(() => {
  const r = StudioAPI.loadScene({
    version: 1,
    name: 'Agent Demo',
    settings: { fps: 30, duration: 4, background: '#0d0d12', lighting: 'studio' },
    camera: { position: [6, 4, 8], target: [0, 1, 0] },
    objects: [
      { id: 'ball', type: 'sphere', position: [0, 1, 0],
        material: { color: '#4c8dff', metalness: 0.4, roughness: 0.2 } },
    ],
  })
  if (!r.ok) throw new Error(JSON.stringify(r.errors))

  StudioAPI.addObject({ id: 'pillar', type: 'cylinder', position: [2.5, 1, 0] })
  StudioAPI.addKeyframe('ball', 0, [0, 1, 0], 'position')
  StudioAPI.addKeyframe('ball', 2, [0, 3, 0], 'position', 'bezier')
  StudioAPI.addKeyframe('ball', 4, [0, 1, 0], 'position', 'bezier')
  StudioAPI.setCamera([7, 5, 9], [0, 1, 0])
})

// render a video without ever showing a window
const video = await page.evaluate(() =>
  StudioAPI.renderVideoSerialized({ format: 'mp4', fps: 30, width: 1280, height: 720 }),
)
await (await import('node:fs/promises')).writeFile('out.mp4', Buffer.from(video.base64, 'base64'))
await browser.close()
```

---

## 🎬 Headless rendering from the CLI

`scripts/headless-render.mjs` serves the built app, opens headless Chromium (software WebGL — works on CI runners), loads your `scene.json` and renders it to a video file.

```bash
# one-time setup: get a browser
npx playwright install chromium

# render (builds dist/ automatically on first run)
npm run render -- public/templates/orbital-cubes.json -o artifacts/orbit.mp4

# options
node scripts/headless-render.mjs scene.json \
  --format webm --fps 60 --width 1920 --height 1080 --bitrate 16 \
  -o out.webm
```

Exit code `0` on success, `1` on validation/browser/render failure — suitable for CI gates. Progress streams to stdout while the page renders at a fixed timestep.

### GitHub Actions example

```yaml
- uses: actions/setup-node@v4
  with: { node-version: 22 }
- run: npm ci
  env: { PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' }
- run: npm run build
- run: npx playwright install --with-deps chromium
- run: node scripts/headless-render.mjs public/templates/neon-showcase.json -o neon.mp4
- uses: actions/upload-artifact@v4
  with: { name: video, path: neon.mp4 }
```

---

## 🌐 Deploying to GitHub Pages

The build uses `base: './'` in `vite.config.ts`, so it works from **any sub-path** (project pages like `https://user.github.io/repo/`).

**Option A — included workflow (recommended).** Commit everything to `main`, then in *Settings → Pages → Source* choose **GitHub Actions**. The workflow in `.github/workflows/deploy.yml` builds, tests and deploys on every push.

**Option B — manual.**

```bash
npm run build
# publish dist/ with your favorite action, e.g. peaceiris/actions-gh-pages:
#   publish_dir: ./dist
```

**Local preview of the production build:** `npm run preview` → http://localhost:4173

---

## ⌨️ Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `G` / `R` / `S` | Move / Rotate / Scale gizmo |
| `Del` / `Backspace` | Delete selected object |
| `Ctrl+Z` · `Ctrl+Shift+Z` | Undo · Redo |
| `Ctrl+S` | Export `scene.json` |
| `Home` / `End` | Jump to first / last frame |
| `PageUp` / `PageDown` | ±10 frames |
| `Esc` | Close dialogs |
| LMB drag / RMB drag / wheel | Orbit / pan / zoom viewport |

Timeline tips: click a ◇ diamond to key that channel at the current frame; click a ◆ to remove it; `Alt/Ctrl`-click a diamond in a track lane to delete it. Enable **Auto-Key** to record transforms while dragging the gizmo.

---

## 🧪 Testing

```bash
npm test        # schema validation + keyframe interpolation unit tests
npm run build   # tsc --noEmit + vite production build (must stay clean)
```

Templates are regenerated with `npm run gen:templates` (keeps the orbit math exact).

---

## 🏗 Architecture notes

- **One scene, two renderers.** `buildSceneGraph(doc)` produces a standalone three.js scene used by the headless renderer; the interactive viewport mounts the same `createObject3D()` objects through r3f `<primitive>`. Visuals are guaranteed to match.
- **Deterministic video.** Frames are rendered at `t = frame / fps` with a dedicated `WebGLRenderer` — wall-clock performance never affects output. Encoding uses WebCodecs (`avc1.*` → `mp4-muxer`, `vp8/vp9` → `webm-muxer`) with a `MediaRecorder` fallback.
- **React ⇄ imperative bridge.** `src/engine/registry.ts` maps object ids to live `THREE.Object3D`s so the API, gizmos and selection outline can operate outside React's render cycle.
- **Pure animation core.** `src/engine/animation.ts` has zero three.js imports — it is unit-tested in plain Node.

### Roadmap

- Curve/parent-relative constraints, NLA-style action stacks
- WebGPU renderer path (`WebGPURenderer`) when stable across browsers
- Audio track + waveform in the timeline
- `.obj` / `.fbx` import

---

## 📄 License

MIT — use it for anything, including shipping AI-generated animations.
