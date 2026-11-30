/**
 * pages/skilljack-console — 技能与领域控制台（对标 skilljack admin console）。
 *
 * 功能：扫描技能库、展示技能与领域映射、批量分配技能到领域、编辑领域
 * 触发/排除词、保存 domains.json（校验 + 原子写 + 备份）、SKILL.md 与附件预览。
 * 所有文件系统操作经 preload → 主进程 IPC 完成，渲染进程零 Node 原语。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AdminState,
  DomainDefinition,
  SkillConsoleDomainsRequest,
  SkillConsoleFileRequest,
  SkillConsoleFilesRequest,
  SkillConsoleStateRequest,
  SkillFileContent,
  SkillRecord,
} from '@shared/types'
import Modal from '../../components/Modal'
import { registerTool, type ToolContext } from '../../lib/tools'
import './SkilljackConsole.css'

const MAX_PREVIEW_BYTES = 1024 * 1024

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`
  return `${(n / 1024).toFixed(1)} KB`
}

function esc(value: unknown): string {
  const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return String(value ?? '').replace(/[&<>"']/g, (c) => map[c])
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function basename(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
}

function splitList(text: string): string[] {
  return text.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
}

function skillByRaw(skills: SkillRecord[], skillsDir: string, raw: string): SkillRecord | undefined {
  const key = raw.trim().toLowerCase()
  const prefix = basename(skillsDir)
  return skills.find((s) =>
    s.name.toLowerCase() === key ||
    s.dirName.toLowerCase() === key ||
    (prefix ? `${prefix}__${s.name}`.toLowerCase() === key : false)
  )
}

function frontmatterTags(skill: SkillRecord): string[] {
  const raw = skill.frontmatter['domain'] ?? skill.frontmatter['domains']
  const values = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : []
  return values.filter((v): v is string => typeof v === 'string' && v.trim() !== '').map((v) => v.trim().toLowerCase())
}

/** 与服务端一致：映射条目优先，frontmatter 作为可移植回退。 */
/**
 * 领域标签色板索引（按名称稳定哈希，同一领域在列表与领域卡片中颜色一致）。
 * 注：原 classify/effectiveDomain 的逐行计算已并入 rowInfoByDir 预计算表。
 */
const DOMAIN_COLOR_SLOTS = 6

function domainColorIndex(name: string): number {
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0
  return hash % DOMAIN_COLOR_SLOTS
}

interface SkilljackConsolePageProps {
  ctx: ToolContext
}

function SkilljackConsolePage({ ctx }: SkilljackConsolePageProps): JSX.Element {
  const [state, setState] = useState<AdminState | null>(null)
  const [draft, setDraft] = useState<DomainDefinition[]>([])
  const [dirty, setDirty] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [searchQuery, setSearchQuery] = useState('')
  const [filterValue, setFilterValue] = useState('__all__')
  const [expandedDomains, setExpandedDomains] = useState<Set<number>>(new Set())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [cfgSkillsDir, setCfgSkillsDir] = useState('')
  const [cfgMapPath, setCfgMapPath] = useState('')
  const [detailSkill, setDetailSkill] = useState<SkillRecord | null>(null)
  const [detailFiles, setDetailFiles] = useState<{ path: string; name: string; group: string; size: number }[] | null>(null)
  const [detailFilesOpen, setDetailFilesOpen] = useState(false)
  const [detailActivePath, setDetailActivePath] = useState('')
  const [detailCache, setDetailCache] = useState<Map<string, SkillFileContent>>(new Map())
  const [detailLoading, setDetailLoading] = useState(false)
  const [toast, setToast] = useState<{ message: string; kind: 'info' | 'success' | 'error' } | null>(null)
  const toastTimer = useRef<number | undefined>(undefined)
  /** 领域面板宽度（px），拖中间分隔条调整 */
  const [domainsWidth, setDomainsWidth] = useState(400)
  const layoutRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null)

  const skillsDir = state?.skillsDir ?? ''
  const mapPath = state?.mapPath ?? ''

  // ---------- 通知（须先于 loadState 定义，避免 TDZ） ----------

  const showToast = useCallback((message: string, kind: 'info' | 'success' | 'error' = 'info') => {
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current)
    setToast({ message, kind })
    toastTimer.current = window.setTimeout(() => setToast(null), 4200)
  }, [])

  // ---------- 领域面板宽度拖拽 ----------

  const onDividerMouseDown = useCallback((event: React.MouseEvent) => {
    event.preventDefault()
    dragRef.current = { startX: event.clientX, startWidth: domainsWidth }
    const onMove = (move: MouseEvent): void => {
      const rect = layoutRef.current?.getBoundingClientRect()
      if (!dragRef.current || !rect) return
      // 技能库至少保留 480px；领域面板最小 260px
      const max = Math.max(300, rect.width - 480)
      const width = Math.min(max, Math.max(260, dragRef.current.startWidth + (dragRef.current.startX - move.clientX)))
      setDomainsWidth(width)
    }
    const onUp = (): void => {
      dragRef.current = null
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }, [domainsWidth])

  // ---------- 加载状态 ----------

  const loadState = useCallback(async (req?: SkillConsoleStateRequest) => {
    try {
      const next = await window.api.skillConsoleState(req)
      setState(next)
      setDraft(JSON.parse(JSON.stringify(next.domains)))
      setDirty(false)
      setSelected(new Set())
      setExpandedDomains(new Set())
      if (next.warnings.length) showToast(`注意：${next.warnings.join('；')}`, 'info')
    } catch (error) {
      ctx.notify(`加载状态失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }, [ctx.notify, showToast])

  useEffect(() => {
    void loadState()
  }, [loadState])

  // ---------- 保存路径配置 ----------

  const applySettings = useCallback(async () => {
    try {
      const res = await window.api.skillConsoleConfig({
        skillsDir: cfgSkillsDir.trim(),
        mapPath: cfgMapPath.trim(),
      })
      if (!res.ok) {
        ctx.notify(res.error ?? '保存路径失败', 'error')
        return
      }
      if (res.state) {
        setState(res.state)
        setDraft(JSON.parse(JSON.stringify(res.state.domains)))
        setDirty(false)
        setSelected(new Set())
        setExpandedDomains(new Set())
      }
      setSettingsOpen(false)
      ctx.notify('路径已保存并重新扫描', 'success')
    } catch (error) {
      ctx.notify(`保存路径失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }, [cfgSkillsDir, cfgMapPath, ctx.notify])

  // ---------- 保存领域映射 ----------

  const saveDomains = useCallback(async () => {
    if (!state || !dirty) return
    const req: SkillConsoleDomainsRequest = {
      skillsDir: state.skillsDir,
      mapPath: state.mapPath,
      version: state.version,
      domains: draft,
    }
    try {
      const res = await window.api.skillConsoleDomains(req)
      if (!res.ok) {
        ctx.notify([res.error ?? '保存失败', ...(res.errors ?? [])].join('\n'), 'error')
        return
      }
      if (res.state) {
        setState(res.state)
        setDraft(JSON.parse(JSON.stringify(res.state.domains)))
      }
      setDirty(false)
      setSelected(new Set())
      ctx.notify(`已保存${res.backupPath ? '，旧文件已自动备份' : ''}`, 'success')
      if (res.warnings?.length) ctx.notify(`写入完成，但有提示：${res.warnings.join('；')}`, 'info')
    } catch (error) {
      ctx.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [state, draft, dirty, ctx.notify])

  // ---------- 计算派生数据 ----------

  const eligibleSkills = useMemo(() => {
    if (!state) return []
    return state.skills.filter((s) => s.valid && s.modelInvocable && !s.isLink)
  }, [state])

  /**
   * 每行渲染信息预计算表。此前每行渲染都现场跑 classify/effectiveDomain，
   * 而 effectiveDomain 内部每碰一个成员就做 O(全库) 的 find，整页重渲代价
   * O(行数×领域×成员×技能库规模)——任何交互（开弹窗/勾选/搜索）都卡。
   * 收敛为：草稿或技能库变化时算一次 O(库规模+映射规模)，渲染查表 O(1)。
   */
  const rowInfoByDir = useMemo(() => {
    const map = new Map<string, { cat: 'user-command' | 'domain' | 'global' | 'issue'; dom: string | null; fromFrontmatter: boolean; assignable: boolean }>()
    if (!state) return map

    // raw → dirName 反查表（name / dirName / prefix__name 三种合法引用形式）
    const rawToDir = new Map<string, string>()
    const prefix = basename(skillsDir)
    for (const s of state.skills) {
      rawToDir.set(s.name.toLowerCase(), s.dirName)
      rawToDir.set(s.dirName.toLowerCase(), s.dirName)
      if (prefix) rawToDir.set(`${prefix}__${s.name}`.toLowerCase(), s.dirName)
    }
    const memberDirs = new Map<string, Set<string>>()
    for (const d of draft) {
      const dirs = new Set<string>()
      for (const raw of d.skills) {
        const dir = rawToDir.get(raw.trim().toLowerCase())
        if (dir) dirs.add(dir)
      }
      memberDirs.set(d.name, dirs)
    }

    for (const s of state.skills) {
      const assignable = s.valid && !s.isLink && s.modelInvocable
      let cat: 'user-command' | 'domain' | 'global' | 'issue' = 'issue'
      let dom: string | null = null
      let fromFrontmatter = false
      if (assignable) {
        for (const d of draft) {
          if (memberDirs.get(d.name)?.has(s.dirName)) { dom = d.name; break }
        }
        if (dom === null) {
          const tags = frontmatterTags(s)
          for (const d of draft) {
            if (tags.includes(d.name.trim().toLowerCase())) { dom = d.name; fromFrontmatter = true; break }
          }
        }
        cat = dom === null ? 'global' : 'domain'
      }
      map.set(s.dirName, { cat, dom, fromFrontmatter, assignable })
    }
    return map
  }, [state, draft, skillsDir])

  const countsByDomain = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const d of draft) counts[d.name] = 0
    for (const skill of eligibleSkills) {
      const info = rowInfoByDir.get(skill.dirName)
      if (info?.dom && counts[info.dom] !== undefined) counts[info.dom] += 1
    }
    return counts
  }, [draft, eligibleSkills, rowInfoByDir])

  /** 由 frontmatter 自动归入（映射里没有）的技能数，按领域统计 */
  const fmCountByDomain = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const d of draft) counts[d.name] = 0
    for (const skill of eligibleSkills) {
      const info = rowInfoByDir.get(skill.dirName)
      if (info?.fromFrontmatter && info.dom && counts[info.dom] !== undefined) counts[info.dom] += 1
    }
    return counts
  }, [draft, eligibleSkills, rowInfoByDir])

  const visibleSkills = useMemo(() => {
    if (!state) return []
    const q = searchQuery.trim().toLowerCase()
    return state.skills.filter((s) => {
      const info = rowInfoByDir.get(s.dirName)
      const dom = info?.dom ?? null
      if (q) {
        const haystack = [s.name, s.dirName, s.description, s.skillPath, dom ?? '全局', ...Object.values(s.frontmatter).map((v) => (typeof v === 'string' ? v : ''))].join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      const cat = info?.cat ?? 'issue'
      if (filterValue === '__global__' && cat !== 'global') return false
      if (filterValue === '__usercmd__' && cat !== 'user-command') return false
      if (filterValue === '__issues__' && s.valid && !s.isLink) return false
      if (filterValue.startsWith('d:') && dom !== filterValue.slice(2)) return false
      return true
    })
  }, [state, searchQuery, filterValue, rowInfoByDir])

  const assignableVisible = useMemo(() => visibleSkills.filter((s) => s.valid && !s.isLink && s.modelInvocable), [visibleSkills])

  // ---------- 变更 ----------

  const applyBulk = useCallback((target: string) => {
    if (!state || selected.size === 0) return
    if (!target) { ctx.notify('先选择目标领域', 'error'); return }

    let domainName = target
    if (target === '__new__') {
      let n = 1
      while (draft.some((d) => d.name === `new-domain-${n}`)) n += 1
      domainName = `new-domain-${n}`
      setDraft([...draft, { name: domainName, description: '', triggers: [], antiTriggers: [], skills: [] }])
    }

    const nextDraft = draft.map((d) => ({
      ...d,
      skills: d.skills.filter((raw) => {
        const s = skillByRaw(state.skills, skillsDir, raw)
        return !(s && selected.has(s.dirName))
      }),
    }))
    if (target !== '__global__') {
      const domain = nextDraft.find((d) => d.name === domainName)
      if (domain) {
        for (const id of selected) {
          const s = state.skills.find((x) => x.dirName === id)
          if (s && s.valid && s.modelInvocable) domain.skills.push(s.name)
        }
      }
    }

    setDraft(nextDraft)
    setSelected(new Set())
    setDirty(true)
    ctx.notify(target === '__global__' ? '已移回全局（记得保存）' : `已分配到「${domainName}」（记得保存）`, 'info')
  }, [draft, state, skillsDir, selected, ctx.notify])

  const toggleSelect = useCallback((dirName: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(dirName); else next.delete(dirName)
      return next
    })
  }, [])

  const toggleSelectAll = useCallback((checked: boolean) => {
    if (checked) setSelected(new Set(assignableVisible.map((s) => s.dirName)))
    else setSelected(new Set())
  }, [assignableVisible])

  const clearSelection = useCallback(() => setSelected(new Set()), [])

  const addDomain = useCallback(() => {
    let n = 1
    while (draft.some((d) => d.name === `new-domain-${n}`)) n += 1
    const newDomain: DomainDefinition = { name: `new-domain-${n}`, description: '', triggers: [], antiTriggers: [], skills: [] }
    setDraft((prev) => {
      const next = [...prev, newDomain]
      setExpandedDomains((exp) => new Set([...exp, prev.length]))
      return next
    })
    setDirty(true)
  }, [draft])

  const deleteDomain = useCallback((index: number) => {
    const name = draft[index]?.name
    if (!name) return
    if (!window.confirm(`删除领域「${name}」？其成员将移回全局。\n（若成员还在 SKILL.md frontmatter 里写了 domain，需另行修改文件。）`)) return
    setDraft((prev) => {
      const next = prev.filter((_, i) => i !== index)
      const nextExpanded = new Set<number>()
      for (const idx of expandedDomains) {
        if (idx < index) nextExpanded.add(idx)
        else if (idx > index) nextExpanded.add(idx - 1)
      }
      setExpandedDomains(nextExpanded)
      return next
    })
    setDirty(true)
  }, [draft, expandedDomains])

  const updateDomainField = useCallback((index: number, field: keyof DomainDefinition, value: unknown) => {
    setDraft((prev) => {
      const next = [...prev]
      next[index] = { ...next[index], [field]: value }
      return next
    })
    setDirty(false)
  }, [])

  const toggleDomainExpanded = useCallback((index: number) => {
    setExpandedDomains((prev) => (prev.has(index) ? new Set([...prev].filter((i) => i !== index)) : new Set([...prev, index])))
  }, [])

  const removeDomainMember = useCallback((domainIndex: number, raw: string) => {
    setDraft((prev) => {
      const next = [...prev]
      next[domainIndex] = { ...next[domainIndex], skills: next[domainIndex].skills.filter((x) => x !== raw) }
      return next
    })
    setDirty(true)
  }, [])

  const openDetail = useCallback((id: string) => {
    if (!state) return
    const s = state.skills.find((x) => x.dirName === id)
    if (!s) return
    setDetailSkill(s)
    setDetailFiles(null)
    setDetailFilesOpen(false)
    setDetailActivePath('')
    setDetailCache(new Map())
    setDetailLoading(false)
  }, [state])

  const loadDetailFiles = useCallback(async () => {
    const skill = detailSkill
    if (!skill || !state) return
    setDetailLoading(true)
    try {
      const req: SkillConsoleFilesRequest = { skillsDir: state.skillsDir, dir: skill.dirName }
      const res = await window.api.skillConsoleFiles(req)
      if (res.error) throw new Error(res.error)
      setDetailFiles((res.files ?? []).filter((f) => f.path !== 'SKILL.md' && f.path !== 'skill.md'))
    } catch (error) {
      ctx.notify(`附件列表读取失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setDetailLoading(false)
    }
  }, [detailSkill, state?.skillsDir, ctx.notify])

  const openDetailFile = useCallback(async (relPath: string) => {
    const skill = detailSkill
    if (!skill || !state) return
    setDetailActivePath(relPath)
    if (relPath === '') return
    const cached = detailCache.get(relPath)
    if (cached) return
    setDetailLoading(true)
    try {
      const req: SkillConsoleFileRequest = { skillsDir: state.skillsDir, dirName: skill.dirName, path: relPath }
      const res = await window.api.skillConsoleFile(req)
      if (res.error) throw new Error(res.error)
      setDetailCache((prev) => new Map(prev).set(relPath, res))
    } catch (error) {
      ctx.notify(`读取失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    } finally {
      setDetailLoading(false)
    }
  }, [detailSkill, state?.skillsDir, ctx.notify])

  const previewText = useCallback((file: SkillFileContent): string => {
    if (file.oversized) return `此文件为 ${formatBytes(file.size)}，超过 ${formatBytes(MAX_PREVIEW_BYTES)} 的预览上限，请在编辑器中查看。`
    if (file.binary) return `二进制文件（${formatBytes(file.size)}），无法以文本预览。`
    if (!file.content) return `（空文件，${formatBytes(file.size)}）`
    return file.content
  }, [])

  // ---------- 渲染 ----------

  return (
    <div className="tool-page skilljack-console">
      <div className="tool-page-header">
        <div>
          <h1>🧰 技能与领域控制台</h1>
          <p className="tool-subtitle">扫描技能库、维护 domains.json 领域映射、预览 SKILL.md 与附件。保存时自动校验并做原子写 + 备份。</p>
        </div>
        <div className="header-actions">
          <button type="button" className="btn btn-ghost" onClick={() => { setCfgSkillsDir(skillsDir); setCfgMapPath(mapPath); setSettingsOpen(true) }} title="配置技能库目录与领域映射路径">路径设置</button>
          <button type="button" className="btn btn-primary" disabled={!dirty} onClick={saveDomains} title="把领域分配草稿写入 domains.json">保存更改</button>
          <button type="button" className="btn btn-ghost" disabled={!dirty} onClick={() => {
            if (dirty && !window.confirm('放弃所有未保存的改动？')) return
            void loadState({ skillsDir, mapPath }).then(() => ctx.notify('已重置为已保存状态', 'info'))
          }} title="放弃未保存的领域分配改动">重置</button>
        </div>
      </div>

      {state && state.warnings.length > 0 && (
        <div className="notice notice-info">{state.warnings.join('；')}</div>
      )}
      {toast && <div className={`toast toast-${toast.kind}`}>{toast.message}</div>}

      <div className="layout" ref={layoutRef}>
        <section className="panel skills-panel">
          <div className="panel-head">
            <div className="panel-title">
              <h2>技能库</h2>
              <span className="count">{visibleSkills.length} / {state?.skills.length ?? 0}</span>
            </div>
            <div className="filters">
              <input
                className="field search-field"
                type="search"
                placeholder="搜索名称、描述、路径、领域…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              <select className="field" value={filterValue} onChange={(e) => setFilterValue(e.target.value)} aria-label="按领域筛选">
                <option value="__all__">全部状态</option>
                <option value="__global__">仅全局技能</option>
                <option value="__usercmd__">仅用户命令（/命令）</option>
                <option value="__issues__">仅异常 / 链接</option>
                {draft.map((d) => <option key={d.name} value={`d:${d.name}`}>领域：{d.name}</option>)}
              </select>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                for (const s of visibleSkills) {
                  if (!s.valid || s.isLink || !s.modelInvocable) continue
                  if (selected.has(s.dirName)) selected.delete(s.dirName); else selected.add(s.dirName)
                }
                setSelected(new Set(selected))
              }} title="反选当前可见技能">反选</button>
            </div>
          </div>

          {selected.size > 0 && (
            <div className="bulkbar">
              <span>已选 <strong>{selected.size}</strong> 个技能</span>
              <select className="field" onChange={(e) => applyBulk(e.target.value)} aria-label="目标领域">
                <option value="">选择目标领域…</option>
                <option value="__new__">＋ 新建领域并分配</option>
                {draft.map((d) => <option key={d.name} value={d.name}>移入：{d.name}</option>)}
                <option value="__global__">移回全局（取消领域）</option>
              </select>
              <button type="button" className="btn btn-sm btn-ghost" onClick={clearSelection}>清空选择</button>
            </div>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="col-check"><input type="checkbox" id="selectAll" checked={assignableVisible.length > 0 && assignableVisible.every((s) => selected.has(s.dirName))} disabled={assignableVisible.length === 0} onChange={(e) => toggleSelectAll(e.target.checked)} aria-label="全选" /></th>
                  <th>技能</th>
                  <th>描述</th>
                  <th>领域</th>
                  <th className="col-num">文件</th>
                  <th className="col-act"></th>
                </tr>
              </thead>
              <tbody>
                {visibleSkills.map((s) => {
                  const info = rowInfoByDir.get(s.dirName)
                  const cat = info?.cat ?? 'issue'
                  const dom = info?.dom ?? null
                  const fromFrontmatter = info?.fromFrontmatter ?? false
                  const assignable = info?.assignable ?? false
                  return (
                    <tr key={s.dirName} className={s.valid ? '' : 'row-invalid'} onClick={() => openDetail(s.dirName)} title="点击查看详情">
                      <td className="col-check" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="row-check" checked={selected.has(s.dirName) && assignable} disabled={!assignable} onChange={(e) => toggleSelect(s.dirName, e.target.checked)} aria-label={`选择 ${esc(s.dirName)}`} /></td>
                      <td>
                        <div className="skill-name">{esc(s.name || s.dirName)}
                          {s.isLink && <span className="tag tag-danger">链接跳过</span>}
                          {!s.valid && !s.isLink && <span className="tag tag-danger">无效</span>}
                        </div>
                        <div className="skill-meta" title={esc(s.skillPath)}>{esc(s.dirName)}</div>
                        {s.issue && <div className="skill-issue">{esc(s.issue)}</div>}
                      </td>
                      <td className="col-desc"><span title={esc(s.description)}>{esc(truncate(s.description || '—', 110))}</span></td>
                      <td className="col-domain">
                        {cat === 'issue' ? <span className="tag tag-danger">异常</span> : cat === 'user-command' ? <span className="tag tag-usercmd">用户命令</span> : dom === null ? <span className="tag tag-plain">全局</span> : (
                          <>
                            <span className={`tag tag-domain tag-dc${domainColorIndex(dom)}`}>{esc(dom)}</span>
                            {fromFrontmatter && <span className="tag tag-warning" title="由 SKILL.md frontmatter 的 domain 字段归入，需改 SKILL.md 才能移出">frontmatter</span>}
                            {s.domain !== dom && <span className="dot-unsaved" title="未保存" />}
                          </>
                        )}
                      </td>
                      <td className="col-num">{s.valid ? esc(s.fileCount) : '—'}</td>
                      <td className="col-act" onClick={(e) => e.stopPropagation()}><button type="button" className="btn btn-sm btn-ghost btn-detail" onClick={() => openDetail(s.dirName)}>详情</button></td>
                    </tr>
                  )
                })}
                {visibleSkills.length === 0 && (
                  <tr><td colSpan={6} className="empty-row">{state?.skills.length === 0 ? '尚未发现技能。请在「路径设置」中指向技能库根目录。' : '没有匹配的技能，换个关键词或筛选条件试试。'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <div
          className="layout-divider"
          role="separator"
          aria-orientation="vertical"
          title="拖动调整领域面板宽度"
          onMouseDown={onDividerMouseDown}
        />

        <aside className="panel domains-panel" style={{ width: domainsWidth }}>
          <div className="panel-head">
            <div className="panel-title">
              <h2>领域</h2>
              <span className="count">{draft.length}</span>
            </div>
            <button type="button" className="btn btn-sm btn-primary" onClick={addDomain}>+ 新建领域</button>
          </div>
          <p className="hint">未分配到任何领域的技能为<strong>全局技能</strong>，按现状全量加载。一个技能只能属于一个领域，分配时会自动从原领域移除。</p>
          <div className="domain-list">
            {draft.length === 0 && <div className="empty-inline">还没有领域。点击「+ 新建领域」，或在左侧多选技能后批量分配。</div>}
            {draft.map((d, i) => {
              const open = expandedDomains.has(i)
              const colorIdx = domainColorIndex(d.name)
              const members = d.skills.map((raw) => {
                const s = skillByRaw(state?.skills ?? [], skillsDir, raw)
                return (
                  <span key={raw} className="chip" title={esc(raw)}>
                    <span className={`dc-dot dc-color-${colorIdx}`} aria-hidden="true" />
                    {esc(s?.name ?? raw)}
                    <button type="button" className="chip-x" onClick={(e) => { e.stopPropagation(); removeDomainMember(i, raw) }} title="移回全局">×</button>
                  </span>
                )
              })
              const fmCount = fmCountByDomain[d.name] ?? 0
              return (
                <div key={d.name} className={`domain-card${open ? '' : ' collapsed'}`}>
                  <div className="dc-head" onClick={() => toggleDomainExpanded(i)}>
                    <button type="button" className="dc-toggle" onClick={(e) => { e.stopPropagation(); toggleDomainExpanded(i) }} aria-expanded={open} title={open ? '收起' : '展开编辑'}>{open ? '▾' : '▸'}</button>
                    <span className={`dc-dot dc-color-${colorIdx}`} aria-hidden="true" title="领域标识色（与技能列表领域标签同色）" />
                    {open ? (
                      <input className="dc-name" defaultValue={d.name} onChange={(e) => updateDomainField(i, 'name', e.target.value.trim())} aria-label="领域名称" spellCheck={false} />
                    ) : (
                      <span className="dc-name-static" title={esc(d.name)} onClick={() => toggleDomainExpanded(i)}>{esc(d.name)}</span>
                    )}
                    <span className="dc-count">{countsByDomain[d.name] ?? 0} 个技能</span>
                    <button type="button" className={`icon-btn dc-del${open ? '' : ' dc-del-collapsed'}`} onClick={(e) => { e.stopPropagation(); deleteDomain(i) }} title="删除领域（成员移回全局）" aria-label="删除领域">×</button>
                  </div>
                  {open ? (
                    <>
                      <label className="dc-field"><span>描述</span><input className="dc-desc" defaultValue={d.description ?? ''} onChange={(e) => updateDomainField(i, 'description', e.target.value)} placeholder="什么时候该展开这个领域" /></label>
                      <label className="dc-field"><span>触发词</span><input className="dc-triggers" defaultValue={(d.triggers ?? []).join(', ')} onChange={(e) => updateDomainField(i, 'triggers', splitList(e.target.value))} placeholder="逗号分隔，中英文皆可" /></label>
                      <label className="dc-field"><span>排除词</span><input className="dc-anti" defaultValue={(d.antiTriggers ?? []).join(', ')} onChange={(e) => updateDomainField(i, 'antiTriggers', splitList(e.target.value))} placeholder="容易误命中的反面场景" /></label>
                      <div className="dc-members">{members.length === 0 && <span className="muted">暂无成员</span>}{members}</div>
                      {fmCount > 0 && <div className="dc-note">另有 {fmCount} 个技能由 SKILL.md 的 <code>domain</code> 自动归入；要移出需修改该技能文件。</div>}
                    </>
                  ) : (
                    <div className="dc-collapsed-desc">{esc(d.description || '（暂无描述，点击展开编辑）')}</div>
                  )}
                </div>
              )
            })}
          </div>
        </aside>
      </div>

      {/* 设置弹窗 */}
      <Modal open={settingsOpen} title="路径设置" onClose={() => setSettingsOpen(false)} width={640}>
        <div className="form-grid">
          <p className="hint">路径会保存到数据目录下的 skilljack-console/config.json，下次启动自动读取。优先级：启动参数 / 环境变量 &gt; 已保存路径。本弹窗只管路径；顶栏「保存更改 / 重置」管的是领域分配草稿。</p>
          <label className="field">
            <span>技能库根目录</span>
            <input className="field" value={cfgSkillsDir} onChange={(e) => setCfgSkillsDir(e.target.value)} spellCheck={false} placeholder="包含若干技能子目录的绝对路径" />
          </label>
          <label className="field">
            <span>领域映射文件 domains.json</span>
            <input className="field" value={cfgMapPath} onChange={(e) => setCfgMapPath(e.target.value)} spellCheck={false} placeholder="domains.json 的绝对路径" />
          </label>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-4)' }}>
          <button type="button" className="btn btn-ghost" onClick={() => setSettingsOpen(false)}>取消</button>
          <button type="button" className="btn btn-primary" onClick={applySettings}>保存并应用</button>
        </div>
      </Modal>

      {/* 技能详情弹窗（可拖右下角自定义宽高） */}
      <Modal open={detailSkill !== null} title={detailSkill ? `技能详情 · ${esc(detailSkill.name || detailSkill.dirName)}` : ''} onClose={() => setDetailSkill(null)} width={900} resizable>
        {detailSkill && (() => {
          const detailInfo = rowInfoByDir.get(detailSkill.dirName)
          const detailCat = detailInfo?.cat ?? 'issue'
          const detailDom = detailInfo?.dom ?? null
          return (
          <>
            {/* 元信息区限高内滚：frontmatter 长内容不再把全文/附件区挤出视口 */}
            <div className="detail-meta">
            <div className="detail-grid">
              <div><span className="dl">目录</span><strong>{esc(detailSkill.dirName)}</strong></div>
              <div><span className="dl">当前分类</span><strong>{detailCat === 'user-command' ? '用户命令（/命令）' : (detailDom ?? '全局')}</strong></div>
              <div><span className="dl">文件数</span><strong>{esc(detailSkill.fileCount)}</strong></div>
              <div><span className="dl">总大小</span><strong>{esc(formatBytes(detailSkill.totalBytes))}</strong></div>
            </div>
            {detailCat === 'user-command' && <div className="detail-warn">此技能标记为 disable-model-invocation：只能由用户手动触发，模型不会自动调用，也不能分配到领域。</div>}
            {detailSkill.issue && <div className="detail-warn">{esc(detailSkill.issue)}</div>}
            <div className="detail-path"><span className="dl">SKILL.md</span><code>{esc(detailSkill.skillPath || '—')}</code></div>
            {detailSkill.topDirs.length > 0 && <div className="detail-path"><span className="dl">子目录</span><code>{esc(detailSkill.topDirs.join(' · '))}</code></div>}
            {frontmatterTags(detailSkill).length > 0 && <div className="detail-warn">此技能的 frontmatter 声明了 domain: {esc(frontmatterTags(detailSkill).join(', '))}。即使从映射中移除，服务端仍会按该字段归域；要彻底移回全局，请修改 SKILL.md。</div>}
            <h4 className="detail-section-title">frontmatter</h4>
            <table className="kv">
              <tbody>
                {Object.entries(detailSkill.frontmatter).map(([k, v]) => (
                  <tr key={k}><th>{esc(k)}</th><td>{esc(typeof v === 'object' ? JSON.stringify(v) : String(v))}</td></tr>
                ))}
                {Object.keys(detailSkill.frontmatter).length === 0 && <tr><td colSpan={2} className="muted">无</td></tr>}
              </tbody>
            </table>
            </div>
            <div className="view-bar">
              <button type="button" className={`view-tab${detailActivePath === '' ? ' is-active' : ''}`} onClick={() => { setDetailActivePath(''); setDetailFilesOpen(false) }}>SKILL.md 全文</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => {
                if (detailFiles === null) void loadDetailFiles()
                setDetailFilesOpen((prev) => !prev)
              }} title="列出此技能目录下的附件文件">查看附件</button>
            </div>
            {detailFilesOpen && detailFiles !== null && (
              <div id="detailFileList" className="file-list">
                {detailLoading && <div className="file-empty">读取附件列表…</div>}
                {!detailLoading && detailFiles.length === 0 && <div className="file-empty">此技能没有附件文件。</div>}
                {!detailLoading && detailFiles.length > 0 && detailFiles.map((f) => (
                  <button key={f.path} type="button" className="file-row" onClick={() => openDetailFile(f.path)} title={esc(f.path)}>
                    <span className="file-name">{f.group ? <span className="file-group">{esc(f.group)}/</span> : ''}{esc(f.name)}</span>
                    <span className="file-size">{esc(formatBytes(f.size))}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="detail-content-pane">
              {detailActivePath === '' ? (
                <pre className="md">{esc(detailSkill.content || '（不可读）')}</pre>
              ) : detailLoading ? (
                <div className="file-empty">读取中…</div>
              ) : (
                <div>{previewText(detailCache.get(detailActivePath) ?? { path: '', size: 0, content: null, binary: false, oversized: false })}</div>
              )}
            </div>
          </>
          )
        })()}
      </Modal>
    </div>
  )
}

registerTool({
  key: 'skilljack-console',
  name: '技能控制台',
  icon: '🧰',
  description: '扫描技能库、维护 domains.json 领域映射、预览 SKILL.md 与附件',
  order: 10,
  render: (ctx) => <SkilljackConsolePage ctx={ctx} />,
})

export default SkilljackConsolePage
