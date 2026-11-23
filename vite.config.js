import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const sizes = [72, 96, 128, 144, 152, 192, 384, 512]

// Content-Security-Policy for production builds: only our own scripts may run, and the
// app may only talk to Zinprex (API, realtime, storage). Dev server is left alone
// because Vite's HMR needs inline scripts.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://api.zinprex.com wss://api.zinprex.com https://*.zinprex.com wss://*.zinprex.com https://*.r2.cloudflarestorage.com https://fonts.googleapis.com https://fonts.gstatic.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

const cspPlugin = {
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml(html) {
    return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
  },
}

export default defineConfig({
  plugins: [
    react(),
    cspPlugin,
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'favicon.png', 'apple-touch-icon.png', 'brand/*.png'],
      manifest: {
        id: '/',
        name: 'oneUnit',
        short_name: 'oneUnit',
        description: 'Sketch, doodle and paint anywhere: a fast, offline-ready drawing canvas.',
        lang: 'en',
        dir: 'ltr',
        theme_color: '#0f0f1a',
        background_color: '#0f0f1a',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'any',
        scope: '/',
        start_url: '/?source=pwa',
        categories: ['art', 'productivity', 'utilities'],
        icons: [
          ...sizes.map((s) => ({ src: `/icons/icon-${s}x${s}.png`, sizes: `${s}x${s}`, type: 'image/png', purpose: 'any' })),
          { src: '/icons/maskable-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        screenshots: [
          { src: '/brand/screenshot-narrow.png', sizes: '1080x1920', type: 'image/png', form_factor: 'narrow', label: 'oneUnit' },
          { src: '/brand/screenshot-wide.png', sizes: '1920x1080', type: 'image/png', form_factor: 'wide', label: 'oneUnit' },
        ],
        shortcuts: [
          { name: 'New drawing', short_name: 'Draw', url: '/?source=shortcut', icons: [{ src: '/icons/icon-96x96.png', sizes: '96x96' }] },
        ],
      },
      workbox: {
        // App shell only. API responses (chats) are deliberately NOT cached by the
        // service worker: they live encrypted in IndexedDB and are wiped on logout.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'fonts', expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
        ],
      },
    }),
  ],
  server: {
    port: 3000,
    host: true,
  },
})
