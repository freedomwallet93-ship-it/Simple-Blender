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
| **Characters** | Bundled `preset: "human"` rig + 17 CC0 motion clips; deterministic `animationSequence` (multi-clip timeline), `composeClip` (walk legs + talking upper body), `retargetFrom` (Mesh2Motion bone-automap) |
| **Lighting & post-FX** | ACES tone mapping, PMREM environment IBL, optional bloom — all declarative in `settings` |
| **Stencil caps** | Clipping planes render solid `capColor` cross-sections (true CSG look, no z-fighting) |
| **Model tools** | `npm run inspect` (fast GLB audit) and `npm run autorig` (bind a skeleton + compute skin weights, pure Node) |
| **Undo/Redo** | `Ctrl+Z` / `Ctrl+Shift+Z` history on every mutation |

---

## 🚀 Quick start

```bash
npm install          # install dependencies
npm run dev          # http://localhost:5173  (hot reload)
npm run build        # typecheck + production build → dist/
npm run preview      # serve dist/ on http://localhost:4173
npm test             # unit tests (schema, sampling, sequences, compose, retarget)
npm run inspect -- model.glb    # audit a GLB (size/bones/clips/warnings)
npm run autorig -- model.glb    # bind the human skeleton + compute skin weights
```

No global toolchain needed beyond Node 18+. The app itself requires **zero installation for end users** — it is a static site.

---

## 🤖 AI Agent Quickstart

The whole engine is declarative: one `scene.json` drives everything — viewport, batch renderer, HUD. Agents never touch the GUI.

```bash
npm ci && npm run build     # tsc --noEmit + vite bundle → dist/
npm test                    # 34 pure-engine tests (schema + sampling + drivers), no browser

# 1) FAST QA first — one labeled PNG contact sheet, seconds not minutes:
node scripts/headless-render.mjs scene.json sheet.png --sheet 0,1.5,3,4.5
node scripts/headless-render.mjs scene.json sheet.png --sheet-count 12 --cols 4

# 2) Full render when the sheet looks right:
node scripts/headless-render.mjs scene.json out.mp4 --duration 6 --fps 30
node scripts/headless-render.mjs scene.json out.mp4 --audio        # ffmpeg-mux scene.audio into MP4
```

`--sheet` renders **only** the listed timestamps into one grid (each cell labeled with its time). Use it to iterate on staging/animation before paying for a full video. Offline sandboxes that block `http://127.0.0.1` can add `--inline` (page built via `setContent()` + base64 `data:` module URLs — no local HTTP server). Local relative `src` paths (e.g. `./models/heart.glb`, `./audio/track.mp3`) are auto-resolved to `data:` URLs by the CLI.

### Scene fields (v2 — lightweight explainer layer)

**Drivers** — closed-form procedural motion at time `t`. Replaces hundreds of keyframes with one rule:

```jsonc
"drivers": [
  { "type": "spin",      "axis": "y", "speed": 1.5 },                          // rad/s, additive rotation
  { "type": "oscillate", "prop": "position", "axis": "y", "amp": 0.3, "freq": 0.5, "phase": 0 },
  { "type": "orbit",     "center": [0, 1, 0], "radius": 3, "speed": 1, "axis": "y" },
  { "type": "bounce",    "amp": 0.5, "freq": 1.1 }                             // arrow bounce (abs-sin)
]
```

**Constraints** (array on object or camera):

```jsonc
"constraints": [
  { "type": "lookAt", "targetId": "core" },     // rotation aims at another object each frame
  { "type": "pivot",  "offset": [0, 0.6, 0] }   // rotate around a hinge point (door/lid/lever)
]
```

**Looping tracks** — wrap time instead of hand-duplicating keys:

```jsonc
"animation": { "rotation": { "keyframes": [ { "time": 0, "value": [0, -0.5, 0] }, { "time": 2, "value": [0, 0.5, 0] } ], "loop": true } }
```

**New channels**: `progress` (dashedArc reveal, 0..1), `ghost` (X-ray cutaway, 0..1), `clip` (glTF mixer time in seconds). All are keyframable like `position`.

**New object types**:

| Type | Key geometry fields |
| --- | --- |
| `arrow` | `length`, `headLength`, `headRadius`, `radius` (+ `bounce` driver) |
| `dashedArc` | `from`, `to`, `arcHeight`, `dashes`, `tube`, `colorA`, `colorB`, `progress` |
| `extrude` | `points: [[x,y], …]` (≥3), `depth` |
| `emitter` | `count`, `shape: point\|sphere\|box`, `velocity`, `spread`, `gravity`, `colorStart`, `colorEnd`, `lifetime`, `particleSize`, `seed` (deterministic at any `t`) |

**Materials**: `"shading": "toon"` (MeshToonMaterial), `"outline": { "color", "thickness" }` (inverted hull), `"ghost": 0..1` (cyan X-ray wireframe), `"clippingPlane": { "normal": [x,y,z], "constant": n, "space": "world"|"local" }`.

**glTF**: `nodeName` (extract sub-object), `targetHeight` (normalize size), `autoGround` (box.min.y → y=0), `clip` (clip name/index) + `clipSpeed` (drives `mixer.setTime`).

**Native 2D HUD** (drawn per-frame, shared by viewport + renders):

```jsonc
"overlays": [
  { "id": "o1", "type": "calloutPill",  "start": 1, "end": 4, "text": "Why?", "anchor": [50, 25] },
  { "id": "o2", "type": "stepBanner",   "start": 0, "end": 3, "step": 1, "text": "STEP 1" },
  { "id": "o3", "type": "pointerArrow", "start": 2, "end": 5, "targetObjectId": "core", "color": "#ffe566" },
  { "id": "o4", "type": "timer",        "start": 0, "end": 8, "anchor": [6, 6], "format": "mm:ss" }
],
"captions": { "words": [ { "text": "hello", "start": 0, "end": 0.6 } ], "highlightColor": "#ffe566", "fontSize": 78, "yPercent": 74 },
"audio":    [ { "src": "./audio/track.mp3", "start": 0, "volume": 0.9 } ]
```

`pointerArrow` targets either screen `[x,y]` percent or a `targetObjectId` auto-projected each frame. Captions sit in the lower-middle safe band (9:16 Shorts friendly). `audio` is muxed by the CLI via `ffmpeg -shortest -movflags +faststart` (`--audio`).

**Templates**: `public/templates/explainer-demo.json` is a full 9:16 demo of every field above (drivers, ghost cutaway, emitter, dashedArc, overlays, captions, camera cuts, pivot + loop). Regenerate all templates with `npm run gen:templates`.

---

## 📦 Repository structure

```
├── index.html                  # entry page
├── public/templates/           # ready-to-play demo scene.json animations
│   ├── orbital-cubes.json
│   ├── neon-showcase.json
│   └── explainer-demo.json     # 9:16 vertical demo of every v2 field
├── scripts/
│   ├── headless-render.mjs     # Playwright CLI renderer (video + contact sheets)
│   ├── generate-templates.mjs  # regenerates the demo templates
│   └── test-engine.mjs         # unit tests for schema + animation math (Node 18+)
└── src/
    ├── components/             # UI: Viewport, Toolbar, Outliner, Properties,
    │                           #     Timeline, SceneJsonPanel, RenderDialog
    ├── engine/                 # the JSON-driven core
    │   ├── buildSceneGraph.ts  # SceneJSON → three.js scene + applyTime(t)
    │   ├── createObject3D.ts   # ObjectConfig → Object3D (primitives/text/glTF)
    │   ├── animation.ts        # keyframe sampling, drivers (pure)
    │   ├── overlays.ts         # 2D HUD: callouts, banners, timer, captions
    │   ├── renderer.ts         # deterministic video + contact-sheet renderer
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
    "fog": { "color": "#101014", "near": 20, "far": 90 },  // optional
    "toneMapping": "aces",      // aces | none (default aces)
    "toneMappingExposure": 1.08,
    "environment": true,        // PMREM room-image image-based lighting
    "bloom": { "strength": 0.6, "radius": 0.8, "threshold": 0.85 }  // optional
  },
  "cameraShakes": [              // optional camera shake bursts
    { "time": 3.2, "duration": 0.6, "intensity": 0.05 }
  ],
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
                                // | arrow | dashedArc | extrude | emitter
  "name": "Hero Cube",          // outliner label (defaults to id)
  "parent": "group_id",         // optional hierarchy
  "position": [0, 1, 0],        // meters
  "rotation": [0, 1.5708, 0],   // Euler XYZ, radians
  "scale": [1, 1, 1],
  "visible": true,
  "castShadow": true,
  "receiveShadow": true,
  "geometry": { /* type-specific, all optional */ },
  "material": { /* PBR + toon/outline/ghost/clipping */ },
  "src": "https://…/model.glb", // type = "gltf": src OR preset
  "preset": "human",            // bundled character (public/assets/human/)
  "clip": "walk",               // embedded clip index or preset clip name
  "clipSpeed": 1,
  "retargetFrom": true,         // retarget clips onto this rig (Mesh2Motion automap)
  "animationSequence": [        // deterministic multi-clip timeline (absolute s)
    { "clip": "idle-a", "start": 0, "end": 2 },
    { "clip": "walk",   "start": 2, "end": 5, "speed": 1.5, "fadeIn": 0.3, "loop": true }
  ],
  "composeClip": { "lower": "walk", "upper": "idle-talking", "splitBone": "spine" },
  "nodeAnimations": {           // per-node motion inside the .glb
    "Head": { "position": { "keyframes": [ { "time": 0, "value": [0,0,0] } ] }, "loop": true }
  },
  "drivers": [ /* procedural motion rules — see AI Agent Quickstart */ ],
  "constraints": [ /* lookAt / pivot — see AI Agent Quickstart */ ],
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
| `gltf` | `src` required — `.glb`/`.gltf` URL (or blob: URL from drag-and-drop); `nodeName`, `targetHeight`, `autoGround`, `clip`, `clipSpeed` |
| `arrow` | `length` (1), `headLength` (0.3), `headRadius` (0.12), `radius` (0.05) — pair with `bounce` driver |
| `dashedArc` | `from` ([-2,0,0]), `to` ([2,0,0]), `arcHeight` (1.5), `dashes` (16), `tube` (0.045), `colorA`, `colorB`, `progress` |
| `extrude` | `points: [[x,y], …]` (≥3 required), `depth` (0.2) |
| `emitter` | `count` (120), `shape` (point), `velocity`, `spread`, `gravity`, `colorStart`, `colorEnd`, `lifetime`, `particleSize`, `seed` |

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
  "side": "front",              // front | back | double
  "shading": "standard",        // standard | toon (MeshToonMaterial)
  "outline": { "color": "#101014", "thickness": 0.02 },  // inverted-hull toon outline
  "ghost": 0.0,                 // 0..1 cyan X-ray cutaway (animatable channel)
  "clippingPlane": { "normal": [1, 0, 0], "constant": 0, "space": "world" }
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

**Channels**: `position`, `rotation`, `scale`, `opacity` (numbers) plus `progress` (dashedArc reveal 0..1), `ghost` (X-ray 0..1), `clip` (glTF mixer seconds) — all `[x,y,z]` for transforms, plain numbers otherwise. A track may be a bare array or wrapped: `{ "keyframes": [...], "loop": true }` to wrap time instead of duplicating keys. Prefer **drivers** for continuous motion (see AI Agent Quickstart).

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
| `renderContactSheet(options)` | Fast QA → `{ ok, base64, width, height, times }` — labeled PNG grid of selected timestamps |
| `screenshot()` | PNG data-URL of the current viewport |
| `ready` | Promise resolved after the first frame is drawn |

**`renderContactSheet` options:** `{ times?: number[], count?: 12, cols?: ≤4, cellWidth?: 320, scene? }` — renders only the requested timestamps (HUD/captions included per cell).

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

## 🎭 Characters (Mesh2Motion)

`preset: "human"` loads the bundled CC0 human (`public/assets/human/model.glb`, 66-bone rig) plus 17 motion clips (idle, talk, walk, run, nod, greet, clap, cheer, turns, dance…). Clips can play three ways:

```jsonc
// 1) single clip
{ "id": "hero", "type": "gltf", "preset": "human", "clip": "walk" },

// 2) deterministic sequence on the master timeline (pure function of t —
//    renders, sheets and scrubbing always agree)
{ "id": "hero", "type": "gltf", "preset": "human",
  "animationSequence": [
    { "clip": "idle-a",       "start": 0, "end": 2 },
    { "clip": "greeting",     "start": 2, "end": 4, "fadeIn": 0.25 },
    { "clip": "walk",         "start": 4, "end": 8, "speed": 1.5 }
  ] },

// 3) composed clip — legs from one clip, upper body from another
{ "id": "hero", "type": "gltf", "preset": "human",
  "composeClip": { "lower": "walk", "upper": "idle-talking" } }
```

`retargetFrom: true` maps any humanoid rig's clips onto the target skeleton via Mesh2Motion's bone-automap (Mixamo / Rigify / canonical-name recognition) and swing-twist retargeting — all in-engine, no server.

Bones, weights and clips can also be prepared offline:

```bash
npm run inspect -- model.glb            # size, bones, clips, material warnings (--json for agents)
npm run autorig -- mesh.glb -o rigged.glb [--skeleton donor.glb] [--smooth]
```

---

## 🎬 Headless rendering from the CLI

`scripts/headless-render.mjs` serves the built app, opens headless Chromium (software WebGL — works on CI runners), loads your `scene.json` and renders it to a video file. Node 18+ compatible (Playwright pinned to 1.61.x); browser resolution: `--chromium <path>` → `PLAYWRIGHT_CHROMIUM_PATH` → Playwright's chromium → `CHROME_BIN`/system Chrome.

```bash
# one-time setup: get a browser
npx playwright install chromium

# full video (position args: <scene.json> <out>)
node scripts/headless-render.mjs public/templates/orbital-cubes.json orbit.mp4 --duration 8 --fps 30
node scripts/headless-render.mjs scene.json out.webm --width 1920 --height 1080 --fps 60
node scripts/headless-render.mjs scene.json out.mp4 --audio          # mux scene.audio via ffmpeg

# fast QA — one labeled contact sheet instead of a video
node scripts/headless-render.mjs scene.json sheet.png --sheet 0,1.5,3,4.5
node scripts/headless-render.mjs scene.json sheet.png --sheet-count 12 --cols 4

# offline sandboxes that block 127.0.0.1 (no HTTP server; data: module URLs)
node scripts/headless-render.mjs scene.json out.mp4 --inline
```

| Flag | Meaning |
| --- | --- |
| `--duration <s>` / `--fps <n>` | clip length / frame rate (from `settings` if omitted) |
| `--width` / `--height` | output resolution |
| `--sheet <t1,t2,…>` | render ONLY those timestamps into one labeled PNG grid |
| `--sheet-count <n>` / `--cols <n>` | evenly spaced n frames (default 12, ≤4 columns) |
| `--audio` | ffmpeg-mux `scene.audio` into MP4 (`-shortest -movflags +faststart`) |
| `--inline` | `setContent()` + base64 `data:` modules — zero localhost |
| `--chromium <path>` / `--no-sandbox` / `--headful` | browser controls |

Exit code `0` on success, `1` on validation/browser/render failure — suitable for CI gates. WebCodecs timestamps are exact (`round(i·10⁶/fps)`), so ffprobe reports `frames == round(duration × fps)`.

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
npm test        # 65 unit tests: schema, sampling, followPath, cameraShakes,
                # nodeAnimations, animationSequence, composeClip, bone-automap, anchor
npm run build   # tsc --noEmit + vite production build (must stay clean)
```

Templates are regenerated with `npm run gen:templates` (keeps the orbit math exact).

**CI video verification** (needs a browser + ffprobe — not available in every sandbox):

```bash
npx playwright install --with-deps chromium
node scripts/headless-render.mjs public/templates/explainer-demo.json sheet.png --sheet-count 4
node scripts/headless-render.mjs public/templates/explainer-demo.json out.mp4
ffprobe -v error -show_entries stream=codec_name,pix_fmt -show_entries format=duration out.mp4
# expect: h264, yuv420p, duration == settings.duration, frames == round(duration × fps)
```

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

Bundled character assets and the retargeting/composition solvers are ported from [Mesh2Motion](https://github.com/Mesh2Motion/mesh2motion-app) — code under **MIT**, `public/assets/human/` model & motion clips under **CC0** (see `LICENSE-MIT.MD` / `LICENSE-CC0.MD` upstream).
