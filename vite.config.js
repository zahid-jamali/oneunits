import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

import pkg from './package.json' with { type: 'json' }

const sizes = [72, 96, 128, 144, 152, 192, 384, 512]

// Bump when the service worker must drop every older cache (old installs that may
// still hold a stale index.html). Every cache this app creates starts with this prefix.
const SW_CACHE_PREFIX = 'oneunit-v2'

// The host serves every static file with "Cache-Control: max-age=31536000, immutable"
// and Cloudflare keeps it at the edge, so a fixed /sw.js never updates. Every build
// therefore gets its own service-worker file name, registered from the hashed bundle.
const BUILD_ID = Date.now().toString(36)
const SW_FILE = `sw-${BUILD_ID}.js`
const SW_CLEANUP_FILE = `sw-cleanup-${BUILD_ID}.js`

// Content-Security-Policy, written as a <meta> tag into the built index.html (the host
// no longer sends a CSP header). frame-ancestors is ignored in a meta tag, so it is left
// out. Not applied to the dev server because Vite injects inline scripts for HMR.
const CSP = [
  "default-src 'self'",
  // Files are uploaded to / downloaded from Zinprex storage on Cloudflare R2 via signed URLs
  "connect-src 'self' https://api.zinprex.com wss://api.zinprex.com https://*.r2.cloudflarestorage.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

const cspPlugin = {
  name: 'inject-csp',
  apply: 'build',
  transformIndexHtml(html) {
    return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
  },
}

const swFilesPlugin = {
  name: 'sw-files',
  apply: 'build',
  generateBundle() {
    // Imported by the generated service worker: on activate, delete every cache that does
    // not belong to the current version (old precaches, old runtime caches, old index.html).
    this.emitFile({
      type: 'asset',
      fileName: SW_CLEANUP_FILE,
      source: `// ${SW_CACHE_PREFIX}
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(
    names.filter((n) => !n.startsWith('${SW_CACHE_PREFIX}-')).map((n) => caches.delete(n))
  )))
})
`,
    })
    // Kill switch for installs still registered on the old fixed /sw.js. Those keep
    // serving a cached index.html (with the host's old blocking CSP header). As soon as
    // they fetch this file, it wipes all caches, unregisters itself and reloads the
    // page from the network, which then registers the current versioned worker.
    this.emitFile({
      type: 'asset',
      fileName: 'sw.js',
      source: `// retired service worker (kill switch)
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.map((n) => caches.delete(n)))
    await self.registration.unregister()
    const clients = await self.clients.matchAll({ type: 'window' })
    clients.forEach((c) => c.navigate(c.url))
  })())
})
`,
    })
  },
}

export default defineConfig({
  plugins: [
    react(),
    cspPlugin,
    swFilesPlugin,
    VitePWA({
      registerType: 'autoUpdate',
      filename: SW_FILE,
      // Registered from src/main.jsx (hashed bundle), not from the edge-cached /registerSW.js
      injectRegister: false,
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
        cacheId: SW_CACHE_PREFIX,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['sw.js', 'sw-*.js', 'registerSW.js'],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        importScripts: [SW_CLEANUP_FILE],
        // Navigations are network-first: never answer them from the precache first,
        // otherwise an old install keeps showing a stale index.html.
        navigateFallback: null,
        directoryIndex: null,
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: `${SW_CACHE_PREFIX}-pages`,
              networkTimeoutSeconds: 4,
              matchOptions: { ignoreSearch: true },
              expiration: { maxEntries: 5 },
              // Offline and never visited this URL: use this version's precached shell
              precacheFallback: { fallbackURL: '/index.html' },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: `${SW_CACHE_PREFIX}-fonts`, expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
        ],
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // Shown in Settings so a device's running build can be compared with the deployed one
    __APP_BUILD__: JSON.stringify(BUILD_ID),
  },
  server: {
    port: 3000,
    host: true,
  },
})
