import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    target: 'es2020',
  },
  // workspace/ 是工具产物层（截图、临时 profile、APK 等，动辄上万文件）。
  // 不排除会被 Vite 全量监听，一有写入就疯狂 reload。
  server: {
    watch: {
      ignored: ['**/workspace/**'],
    },
  },
})
