import { createRoot } from 'react-dom/client'
import { installApi } from '../../lib/api'
import App from './App'
import './styles/global.css'

// Tauri IPC 版 window.api 安装（替代 Electron preload 的 contextBridge 注入）；
// 必须在 App 渲染前完成——App 首次 effect 就会调 window.api.scanPorts / onMenuCommand。
installApi()

createRoot(document.getElementById('root')!).render(<App />)