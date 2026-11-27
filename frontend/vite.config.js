import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Все запросы к /api, /media и /ws уходят на Python-бекенд
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,          // доступ с телефона по Wi-Fi
    allowedHosts: true,  // доступ через ngrok
    proxy: {
      '/api': 'http://localhost:8000',
      '/media': 'http://localhost:8000',
      '/ws': { target: 'ws://localhost:8000', ws: true },
    },
  },
})
