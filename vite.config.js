import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

import pkg from './package.json' with { type: 'json' }

const sizes = [72, 96, 128, 144, 152, 192, 384, 512]

// Bump when the service worker must drop every older cache (old installs that may
// still hold a stale index.html). Every cache this app creates starts with this prefix.
const SW_CACHE_PREFIX = 'oneunit-v2'

// Content-Security-Policy, written as a <meta> tag into the built index.html (the host
// no longer sends a CSP header). frame-ancestors is ignored in a meta tag, so it is left
// out. Not applied to the dev server because Vite injects inline scripts for HMR.
const CSP = [
  "default-src 'self'",
  "connect-src 'self' https://api.zinprex.com wss://api.zinprex.com",
  "img-src 'self' data: blob: https:",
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

// Imported by the generated service worker: on activate, delete every cache that does
// not belong to the current version (old precaches, old runtime caches, old index.html).
const swCleanupPlugin = {
  name: 'sw-cleanup',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'sw-cleanup.js',
      source: `// ${SW_CACHE_PREFIX}
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(
    names.filter((n) => !n.startsWith('${SW_CACHE_PREFIX}-')).map((n) => caches.delete(n))
  )))
})
`,
    })
  },
}

export default defineConfig({
  plugins: [
    react(),
    cspPlugin,
    swCleanupPlugin,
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
        cacheId: SW_CACHE_PREFIX,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        importScripts: ['sw-cleanup.js'],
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
  },
  server: {
    port: 3000,
    host: true,
  },
})
