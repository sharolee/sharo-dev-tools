/**
 * menu.ts — Windows 应用标准菜单栏（常驻显示，不自动隐藏）。
 * 菜单事件通过 webContents.send 推给渲染进程；渲染进程只订阅 window.api.onMenuCommand。
 */

import { Menu, dialog, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { MENU_COMMANDS } from '@shared/ipc'

export type MenuAction = 'rescan' | 'launcher-manager' | 'goto'

export function setupMenu(win: BrowserWindow, onAction: (action: MenuAction, payload?: string) => void): Menu {
  const send = (command: string, payload?: string): void => {
    if (!win.isDestroyed()) win.webContents.send(command, payload)
  }
  const action = (name: MenuAction, payload?: string) => (): void => {
    onAction(name, payload)
    send(name === 'goto' ? MENU_COMMANDS.goto : name === 'rescan' ? MENU_COMMANDS.rescan : MENU_COMMANDS.launcherManager, payload)
  }

  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '重新扫描端口', accelerator: 'CmdOrCtrl+R', click: action('rescan') },
        { label: '启动管理…', accelerator: 'CmdOrCtrl+L', click: action('launcher-manager') },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' }
      ]
    },
    {
      label: '工具',
      submenu: [
        { label: '端口扫描', accelerator: 'CmdOrCtrl+1', click: action('goto', 'port-scanner') },
        { label: 'Cloudflare 快速通道', accelerator: 'CmdOrCtrl+2', click: action('goto', 'cf-tunnel') },
        { label: '技能控制台', accelerator: 'CmdOrCtrl+3', click: action('goto', 'skilljack-console') },
        { type: 'separator' },
        { label: '关于 / 扩展指南', click: action('goto', 'about') }
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '使用说明', accelerator: 'F1', click: action('goto', 'about') },
        {
          label: '关于 sharoDevTools',
          click: () => {
            void dialog.showMessageBox(win, {
              type: 'info',
              title: '关于 sharoDevTools',
              message: 'sharoDevTools',
              detail: '本机开发工具箱 · Electron 版\n端口扫描 / Cloudflare 快速通道 / 可扩展工具注册表'
            })
          }
        }
      ]
    }
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
  return menu
}
