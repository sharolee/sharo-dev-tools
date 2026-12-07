import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

/**
 * Tauri v2 前端构建（替代 electron-vite 的 renderer 段；对标 SSM vite.config.ts）。
 *
 * - root 指向 renderer（src/renderer/index.html 为入口）；
 * - dev server 端口 5184（与 src-tauri/tauri.conf.json 的 devUrl 对齐，strictPort 防止
 *   端口被占用时静默跳号导致 Tauri 白屏）；
 * - 产物输出到 out/renderer（与 tauri.conf.json 的 frontendDist 对齐）。
 */
export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  resolve: {
    alias: {
      '@renderer': resolve(__dirname, 'src/renderer/src'),
      '@shared': resolve(__dirname, 'src/shared'),
      '@api': resolve(__dirname, 'src/lib')
    }
  },
  server: {
    port: 5184,
    strictPort: true
  },
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true
  }
})