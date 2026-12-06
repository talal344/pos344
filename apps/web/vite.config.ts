import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { pwaShell } from './pwa/plugin'
import { fileURLToPath } from 'node:url'

const envDir = fileURLToPath(new URL('../../', import.meta.url))

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, 'VITE_')
  const authenticationConfigured = Boolean(env.VITE_SUPABASE_URL && (env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY))
  return {
    plugins: [react(), pwaShell()],
    envDir,
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
    build: {
      rollupOptions: { output: { manualChunks(moduleId) {
        if (authenticationConfigured && moduleId.includes('/node_modules/@supabase/')) return 'supabase'
        if (moduleId.includes('/node_modules/dexie/')) return 'offline-storage'
      } } },
    },
    define: {
      __APP_VERSION__: JSON.stringify('0.1.0'),
      __BRAND_NAME__: JSON.stringify(env.VITE_APP_NAME || 'POS Pro'),
    },
  }
})
