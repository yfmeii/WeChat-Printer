import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const directory = (relativePath: string) => fileURLToPath(new URL(relativePath, import.meta.url))
const backendOrigin = `http://127.0.0.1:${process.env.PORT || 4173}`

export default defineConfig({
  root: directory('./src'),
  publicDir: false,
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': directory('./src') } },
  server: {
    host: '0.0.0.0',
    fs: { allow: [directory('./src'), directory('./node_modules')] },
    proxy: { '/v1': backendOrigin, '/images/': backendOrigin },
  },
  build: { outDir: directory('./dist'), emptyOutDir: true },
})
