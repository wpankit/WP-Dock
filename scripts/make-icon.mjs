// Renders build/icon.svg into build/icon.icns (all sizes macOS asks for).
// Run with Electron, not Node:  npx electron scripts/make-icon.mjs   (or: npm run icon)
import { app, BrowserWindow, nativeImage } from 'electron'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svg = readFileSync(path.join(root, 'build', 'icon.svg'), 'utf8')
const iconset = path.join(root, 'build', 'icon.iconset')
const icns = path.join(root, 'build', 'icon.icns')

app.dock?.hide()
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 1024,
      useContentSize: true,
      transparent: true,
      frame: false,
    })
    const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await new Promise((r) => setTimeout(r, 300))
    // Captured at the display's scale factor; normalise to a 1024 px master.
    const master = (await win.webContents.capturePage()).resize({ width: 1024, height: 1024, quality: 'best' })
    rmSync(iconset, { recursive: true, force: true })
    mkdirSync(iconset, { recursive: true })
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const px = size * scale
        const img =
          px === 1024
            ? master
            : nativeImage.createFromBuffer(master.toPNG()).resize({ width: px, height: px, quality: 'best' })
        writeFileSync(path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`), img.toPNG())
      }
    }
    execFileSync('iconutil', ['-c', 'icns', iconset, '-o', icns])
    rmSync(iconset, { recursive: true, force: true })
    console.log(`wrote ${path.relative(root, icns)}`)
    app.exit(0)
  } catch (err) {
    console.error(err)
    app.exit(1)
  }
})
