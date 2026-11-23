// Generates clean PWA icons from logo.jpg
// Extracts the white "1U" mark (drops the checkerboard background) and
// places it on a solid brand background. Run: node scripts/generate-icons.mjs
import { createCanvas, loadImage } from 'canvas'
import { writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'

const BG = '#0f0f1a'
const ACCENT = '#00d4aa'
const img = await loadImage(resolve('logo.jpg'))

// 1) Extract white pixels from a region into a transparent canvas, auto-cropped
function extract(region, threshold = 185) {
  const c = createCanvas(img.width, img.height)
  const ctx = c.getContext('2d')
  ctx.drawImage(img, 0, 0)
  const { x, y, w, h } = region
  const data = ctx.getImageData(x, y, w, h)
  let minX = w, minY = h, maxX = 0, maxY = 0
  for (let i = 0; i < data.data.length; i += 4) {
    const [r, g, b] = data.data.slice(i, i + 3)
    const lum = 0.299 * r + 0.587 * g + 0.114 * b
    // soft alpha ramp gives anti-aliased edges
    const a = Math.max(0, Math.min(255, ((lum - threshold) / (255 - threshold)) * 255 * 1.6))
    data.data[i] = data.data[i + 1] = data.data[i + 2] = 255
    data.data[i + 3] = a
    if (a > 40) {
      const px = (i / 4) % w, py = Math.floor(i / 4 / w)
      minX = Math.min(minX, px); maxX = Math.max(maxX, px)
      minY = Math.min(minY, py); maxY = Math.max(maxY, py)
    }
  }
  const out = createCanvas(maxX - minX + 1, maxY - minY + 1)
  const octx = out.getContext('2d')
  const tmp = createCanvas(w, h)
  tmp.getContext('2d').putImageData(data, 0, 0)
  octx.drawImage(tmp, -minX, -minY)
  return out
}

const mark = extract({ x: 540, y: 180, w: 330, h: 310 })
const wordmark = extract({ x: 500, y: 490, w: 410, h: 100 }, 120)

mkdirSync('public/icons', { recursive: true })
mkdirSync('public/brand', { recursive: true })

function icon(size, { scale = 0.56, radius = 0, ring = true } = {}) {
  const c = createCanvas(size, size)
  const ctx = c.getContext('2d')
  // background with subtle vertical gradient
  const g = ctx.createLinearGradient(0, 0, 0, size)
  g.addColorStop(0, '#1a1a2e')
  g.addColorStop(1, BG)
  ctx.fillStyle = g
  if (radius) {
    ctx.beginPath()
    ctx.roundRect(0, 0, size, size, radius)
    ctx.fill()
  } else {
    ctx.fillRect(0, 0, size, size)
  }
  if (ring) {
    // faint accent glow behind the mark
    const rg = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size * 0.42)
    rg.addColorStop(0, 'rgba(0,212,170,0.22)')
    rg.addColorStop(1, 'rgba(0,212,170,0)')
    ctx.fillStyle = rg
    ctx.fillRect(0, 0, size, size)
  }
  const s = (size * scale) / Math.max(mark.width, mark.height)
  const w = mark.width * s, h = mark.height * s
  ctx.drawImage(mark, (size - w) / 2, (size - h) / 2, w, h)
  return c
}

const save = (c, p) => { writeFileSync(resolve(p), c.toBuffer('image/png')); console.log('wrote', p) }

for (const size of [72, 96, 128, 144, 152, 192, 384, 512]) {
  save(icon(size), `public/icons/icon-${size}x${size}.png`)
}
// Maskable: mark inside the 80% safe zone
save(icon(512, { scale: 0.46 }), 'public/icons/maskable-512x512.png')
save(icon(192, { scale: 0.46 }), 'public/icons/maskable-192x192.png')
save(icon(180, { scale: 0.58 }), 'public/apple-touch-icon.png')
save(icon(64, { scale: 0.72, ring: false, radius: 14 }), 'public/favicon.png')
save(icon(32, { scale: 0.78, ring: false, radius: 7 }), 'public/favicon.ico')

// Transparent marks for in-app use
save(mark, 'public/brand/mark.png')
save(wordmark, 'public/brand/wordmark.png')

// Splash-like screenshot assets used by the install prompt
function screenshot(w, h) {
  const c = createCanvas(w, h)
  const ctx = c.getContext('2d')
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, w, h)
  const s = (Math.min(w, h) * 0.3) / mark.width
  ctx.drawImage(mark, (w - mark.width * s) / 2, h * 0.32, mark.width * s, mark.height * s)
  const ws = (Math.min(w, h) * 0.42) / wordmark.width
  ctx.drawImage(wordmark, (w - wordmark.width * ws) / 2, h * 0.32 + mark.height * s + h * 0.04, wordmark.width * ws, wordmark.height * ws)
  ctx.fillStyle = ACCENT
  ctx.fillRect(w * 0.42, h * 0.78, w * 0.16, Math.max(4, h * 0.006))
  return c
}
save(screenshot(1080, 1920), 'public/brand/screenshot-narrow.png')
save(screenshot(1920, 1080), 'public/brand/screenshot-wide.png')
