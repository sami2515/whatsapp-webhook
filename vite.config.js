import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  server: {
    proxy: {
      '/api': 'http://localhost:5000',
      '/uploads': 'http://localhost:5000'
    }
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        importScripts: ['/sw-push.js']
      },
      includeAssets: [
        'pwa-192x192.png',
        'pwa-512x512.png',
        'notification-icon-192.png',
        'notification-badge-96.png'
      ],
      manifest: {
        name: 'TestTayar Admin',
        short_name: 'TestTayar Admin',
        description: 'Staff workspace for the TestTayar WhatsApp inbox',
        theme_color: '#111b21',
        background_color: '#111b21',
        display: 'standalone',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable'
          }
        ]
      }
    })
  ],
})
