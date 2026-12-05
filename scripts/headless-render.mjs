#!/usr/bin/env node
/**
 * headless-render.mjs — render any scene.json to a video file from the
 * command line, without opening a visible browser window.
 *
 * Designed for AI agents and CI (GitHub Actions):
 *
 *   node scripts/headless-render.mjs scene.json -o out.mp4 --fps 30 --width 1280 --height 720
 *   node scripts/headless-render.mjs public/templates/orbital-cubes.json --format webm
 *
 * First run requires a browser:  npx playwright install chromium
 *
 * Exit codes: 0 success · 1 failure (validation / browser / render error)
 */

import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, extname, join, resolve, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

/* ------------------------------------------------------------------ */
/* CLI parsing                                                         */
/* ------------------------------------------------------------------ */

function parseArgs(argv) {
  const args = { _: [], format: 'mp4', fps: undefined, width: undefined, height: undefined, bitrate: 8, out: undefined }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => argv[++i]
    switch (a) {
      case '-o':
      case '--output':
        args.out = next()
        break
      case '--fps':
        args.fps = parseInt(next(), 10)
        break
      case '--width':
        args.width = parseInt(next(), 10)
        break
      case '--height':
        args.height = parseInt(next(), 10)
        break
      case '--format':
        args.format = next()
        break
      case '--bitrate':
        args.bitrate = parseFloat(next())
        break
      case '-h':
      case '--help':
        args.help = true
        break
      default:
        args._.push(a)
    }
  }
  return args
}

const HELP = `
Simple Blender Studio — headless render

Usage:
  node scripts/headless-render.mjs <scene.json> [options]

Options:
  -o, --output <file>   Output path (default: artifacts/<scene>-<w>x<h>-<fps>fps.<ext>)
  --format mp4|webm     Container (default mp4; falls back to webm if H.264 unsupported)
  --fps <n>             Override scene fps
  --width <n>           Override output width
  --height <n>          Override output height
  --bitrate <mbps>      Video bitrate in Mbps (default 8)
  -h, --help            Show this help

Setup (once):  npx playwright install chromium
Exit codes:    0 success · 1 failure
`.trim()

/* ------------------------------------------------------------------ */
/* Static file server (serves dist/)                                   */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
}

async function startStaticServer(dir) {
  const server = createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname)
      if (urlPath.endsWith('/')) urlPath += 'index.html'
      let file = join(dir, urlPath)
      // prevent path traversal
      if (!file.startsWith(dir)) {
        res.writeHead(403).end()
        return
      }
      if (!existsSync(file)) file = join(dir, 'index.html') // SPA fallback
      const data = await readFile(file)
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' })
      res.end(data)
    } catch {
      res.writeHead(500).end()
    }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address()
  return { server, url: `http://127.0.0.1:${port}/` }
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || args._.length === 0) {
    console.log(HELP)
    process.exit(args.help ? 0 : 1)
  }

  const scenePath = resolve(process.cwd(), args._[0])
  if (!existsSync(scenePath)) {
    console.error(`✗ scene file not found: ${scenePath}`)
    process.exit(1)
  }

  let scene
  try {
    scene = JSON.parse(await readFile(scenePath, 'utf8'))
  } catch (e) {
    console.error(`✗ failed to parse ${scenePath}: ${e.message}`)
    process.exit(1)
  }

  /* ensure the app is built */
  const distDir = join(root, 'dist')
  if (!existsSync(join(distDir, 'index.html'))) {
    console.log('• dist/ not found — building the app first…')
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const build = spawnSync(npm, ['run', 'build'], { cwd: root, stdio: 'inherit' })
    if (build.status !== 0) {
      console.error('✗ build failed')
      process.exit(1)
    }
  }

  /* serve dist */
  const { server, url } = await startStaticServer(distDir)
  console.log(`• serving dist/ at ${url}`)

  /* launch browser with software WebGL (works on headless CI runners) */
  const launchArgs = [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
  ]

  let browser
  try {
    browser = await chromium.launch({ headless: true, args: launchArgs })
  } catch (e) {
    console.warn(`• playwright chromium unavailable (${e.message.split('\n')[0]})`)
    try {
      browser = await chromium.launch({ headless: true, channel: 'chrome', args: launchArgs })
      console.log('• fell back to system Chrome')
    } catch (e2) {
      console.error('✗ no browser available. Run:  npx playwright install chromium')
      process.exit(1)
    }
  }

  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.on('pageerror', (err) => console.warn(`  [page] ${err.message}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.warn(`  [console] ${msg.text()}`)
    })

    console.log('• opening app…')
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForFunction(() => !!window.StudioAPI, null, { timeout: 30_000 })
    // wait for first frame, but never hang forever if WebGL is unavailable
    await page.evaluate(() =>
      Promise.race([
        window.StudioAPI.ready,
        new Promise((r) => setTimeout(r, 20_000)),
      ]),
    )
    console.log('• StudioAPI ready')

    /* load the scene (schema-validated in-page) */
    const validation = await page.evaluate((doc) => window.StudioAPI.validateScene(doc), scene)
    if (!validation.ok) {
      console.error('✗ scene validation failed:')
      for (const err of validation.errors.slice(0, 10)) console.error(`    ${err.path || '(root)'}: ${err.message}`)
      process.exitCode = 1
      return
    }
    const applied = await page.evaluate((doc) => {
      const r = window.StudioAPI.loadScene(doc)
      return { ok: r.ok, errors: r.errors }
    }, scene)
    if (!applied.ok) {
      console.error('✗ loadScene failed:', JSON.stringify(applied.errors, null, 2))
      process.exitCode = 1
      return
    }
    console.log(`• scene "${scene.name ?? basename(scenePath)}" loaded`)

    /* render (JSON-serializable result with base64 payload) */
    const renderOpts = { format: args.format, bitrate: args.bitrate * 1_000_000, trackProgress: true }
    if (args.fps) renderOpts.fps = args.fps
    if (args.width) renderOpts.width = args.width
    if (args.height) renderOpts.height = args.height

    console.log('• rendering…')
    const started = Date.now()
    const renderPromise = page.evaluate((opts) => window.StudioAPI.renderVideoSerialized(opts), renderOpts)

    // poll progress while rendering
    let lastLogged = -1
    const timer = setInterval(async () => {
      try {
        const p = await page.evaluate(() => window.__studioRenderProgress ?? null)
        if (p && p.percent !== lastLogged && p.total > 0) {
          lastLogged = p.percent
          process.stdout.write(`\r  ${p.phase} ${p.frame}/${p.total} (${p.percent}%)   `)
        }
      } catch {
        /* page may be busy */
      }
    }, 400)

    const result = await renderPromise
    clearInterval(timer)
    process.stdout.write('\r')

    if (!result.ok) {
      console.error(`✗ render failed: ${result.error}`)
      process.exitCode = 1
      return
    }

    /* write output file */
    const outPath = args.out
      ? resolve(process.cwd(), args.out)
      : join(root, 'artifacts', `${basename(scenePath, '.json')}-${result.width}x${result.height}-${result.fps}fps.${result.filename.split('.').pop()}`)
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, Buffer.from(result.base64, 'base64'))

    const secs = ((Date.now() - started) / 1000).toFixed(1)
    console.log(`✓ rendered ${result.frames} frames in ${secs}s`)
    console.log(`  codec      ${result.codec}`)
    console.log(`  resolution ${result.width}×${result.height} @ ${result.fps} fps`)
    console.log(`  output     ${outPath}`)
  } finally {
    await browser.close()
    server.close()
  }
}

main().catch((e) => {
  console.error('✗ unexpected error:', e)
  process.exit(1)
})
