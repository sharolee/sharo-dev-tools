/**
 * pages/about — 关于 / 扩展指南（对标 devtools tools/about.py）。
 * 新增工具的注册方式写在这里，保证后续扩展不用翻源码。
 */

import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/types'
import { registerTool } from '../../lib/tools'
import './About.css'

function AboutPage(): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    void window.api.appInfo().then(setInfo).catch(() => setInfo(null))
  }, [])

  return (
    <div className="tool-page about-page">
      <div>
        <h1>📖 关于 / 扩展指南</h1>
        <p className="tool-subtitle">sharoDevTools — 本机开发工具箱（Electron + React + TypeScript）</p>
      </div>

      <section className="panel">
        <h2>环境信息</h2>
        <div className="about-grid">
          <div><span>版本</span><strong>{info?.version ?? '—'}</strong></div>
          <div><span>平台</span><strong>{info?.platform ?? '—'}</strong></div>
          <div><span>数据目录</span><strong className="mono">{info?.dataDir ?? '—'}</strong></div>
        </div>
        <p className="hint-text">
          隧道登记表 tunnels.json、启动命令 launchers.json 与日志均保存在数据目录下，删除该目录即可重置全部运行期状态。
        </p>
      </section>

      <section className="panel">
        <h2>新增一个工具（三步）</h2>
        <ol className="steps">
          <li>
            <strong>写页面组件</strong>
            <p>在 <code>src/renderer/src/pages/&lt;工具名&gt;/</code> 新建组件与 CSS，页面从 props 拿到 <code>ToolContext</code>（扫描结果、刷新、通知等）。</p>
          </li>
          <li>
            <strong>注册工具</strong>
            <p>在组件模块顶层调用 <code>registerTool(&#123; key, name, icon, description, order, render &#125;)</code>；顶部「工具」菜单会自动出现新条目。</p>
          </li>
          <li>
            <strong>接入注册表</strong>
            <p>在 <code>src/renderer/src/tools/index.ts</code> 增加一行 <code>import '../pages/&lt;工具名&gt;/&lt;组件&gt;'</code> 触发注册。需要系统操作时，先在 <code>src/shared/types.ts</code> 补契约并同步 <code>src-tauri/src/shared.rs</code> 镜像，再在 <code>src-tauri/src/commands.rs</code> 写命令（注册进 <code>src-tauri/src/main.rs</code> 的 generate_handler）并在 <code>src/lib/api.ts</code> 封装。</p>
          </li>
        </ol>
      </section>

      <section className="panel">
        <h2>已注册工具</h2>
        <div className="about-grid">
          <div><span>端口扫描</span><strong>🔍 端口 / HTTP 服务探测、进程详情、安全终止</strong></div>
          <div><span>Cloudflare 快速通道</span><strong>☁️ cloudflared 隧道创建与停止</strong></div>
          <div><span>技能控制台</span><strong>🧰 技能库扫描与 domains.json 领域映射维护</strong></div>
          <div><span>关于 / 扩展指南</span><strong>📖 环境信息与工具扩展三步指南</strong></div>
        </div>
        <p className="hint-text">
          技能控制台的文件系统操作走 Rust 主进程 <code>src-tauri/src/services/skill_console.rs</code>，经 <code>src/shared/types.ts</code> 契约与
          <code>src/lib/api.ts</code>（@tauri-apps/api）访问，渲染进程零 Node 原语。Electron 存量版（<code>src/main/</code>）移植期保留，经 dev:electron 使用。
        </p>
      </section>

      <section className="panel">
        <h2>快捷键</h2>
        <div className="about-grid">
          <div><span>重新扫描</span><strong>Ctrl + R</strong></div>
          <div><span>启动管理</span><strong>Ctrl + L</strong></div>
          <div><span>切换工具</span><strong>Ctrl + 1 / Ctrl + 2</strong></div>
          <div><span>使用说明</span><strong>F1</strong></div>
        </div>
      </section>
    </div>
  )
}

registerTool({
  key: 'about',
  name: '关于 / 扩展指南',
  icon: '📖',
  description: '环境信息、快捷键与工具扩展三步指南',
  order: 99,
  render: () => <AboutPage />
})

export default AboutPage
