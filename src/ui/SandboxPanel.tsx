import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import type { ChatConfig } from '@/chat/client'
import type { SandboxProject } from '@/db'
import { getRepo } from '@/db/runtime'
import { useApp } from '@/chat/store'
import { starterFiles } from '@/chat/sandbox'
import { importZip } from '@/chat/sandbox-import'
import AuxModelPicker from './aux-model-picker'
import { CloseIcon } from './icons'

/**
 * 抽屉第三页签：沙盒里的作品列表。
 *
 * 只有极简模式 + 创造模式才会挂到这里（判断在 SessionDrawer）。
 * 列表只负责名册：新建、改名、删除、点开；文件与预览都在全屏的作品页里。
 */
export default function SandboxPanel() {
  const openSandbox = useApp((s) => s.openSandbox)
  const config = useApp((s) => s.config)
  const saveConfig = useApp((s) => s.saveConfig)
  const sandboxProjectId = useApp((s) => s.sandboxProjectId)
  const clearSandbox = useApp((s) => s.clearSandbox)
  const bumpSandbox = useApp((s) => s.bumpSandbox)
  const [projects, setProjects] = useState<SandboxProject[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  const [modelOpen, setModelOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const zipRef = useRef<HTMLInputElement>(null)
  const [zipBusy, setZipBusy] = useState(false)

  const reload = async () => {
    try {
      setProjects(await getRepo().listSandboxProjects())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void reload()
  }, [])

  useEffect(() => {
    if (creating) inputRef.current?.focus()
  }, [creating])

  /** 导入 zip：解包 → 校验入口与引用齐全 → 建作品并打开 */
  const onZip = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    // 先取快照再清 value，否则 FileList 会跟着被清空
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    setZipBusy(true)
    setError(null)
    try {
      if (file.size > 24 * 1024 * 1024) {
        setError(`这个 zip 太大（${(file.size / 1024 / 1024).toFixed(1)} MB），上限 24 MB`)
        return
      }
      const result = importZip(new Uint8Array(await file.arrayBuffer()))
      if (!result.ok) {
        setError(result.error ?? '导入失败')
        return
      }
      const title = file.name.replace(/\.zip$/i, '').trim().slice(0, 24) || '导入的作品'
      const project = await getRepo().createSandboxProject(title, result.entry ?? 'index.html', result.files)
      await reload()
      openSandbox(project.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setZipBusy(false)
    }
  }

  const create = async () => {    if (busy) return
    const title = name.trim() || '未命名作品'
    setBusy(true)
    try {
      const project = await getRepo().createSandboxProject(title, 'index.html', starterFiles())
      setName('')
      setCreating(false)
      await reload()
      openSandbox(project.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (project: SandboxProject) => {
    if (!window.confirm(`删除「${project.name}」？项目里的文件会一起删掉，不能撤销。`)) return
    try {
      await getRepo().deleteSandboxProject(project.id)
      // 删的正好是当前作用域：一起清掉，否则输入框上方会留着「正在改：已删掉的作品」
      if (sandboxProjectId === project.id) clearSandbox()
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const startRename = (project: SandboxProject) => {
    setRenaming(project.id)
    setRenameText(project.name)
  }

  const commitRename = async (project: SandboxProject) => {
    const title = renameText.trim()
    setRenaming(null)
    if (!title || title === project.name) return
    try {
      await getRepo().renameSandboxProject(project.id, title)
      // 输入框上方那行「正在改：xxx」跟着改名走
      bumpSandbox()
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-2">
        {creating ? (
          <div className="rounded-lg border border-neutral-200 p-2">
            <input
              ref={inputRef}
              className="w-full rounded-md bg-neutral-100 px-2 py-1.5 text-sm outline-none placeholder:text-neutral-400"
              placeholder="作品名称，比如「单词卡」"
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void create()
                if (e.key === 'Escape') {
                  setCreating(false)
                  setName('')
                }
              }}
            />
            <div className="mt-2 flex gap-2">
              <button
                className="flex-1 rounded-md bg-neutral-900 py-1.5 text-xs text-white disabled:opacity-40"
                disabled={busy}
                onClick={() => void create()}
              >
                {busy ? '创建中…' : '创建并打开'}
              </button>
              <button
                className="rounded-md border border-neutral-200 px-3 py-1.5 text-xs text-neutral-600"
                onClick={() => {
                  setCreating(false)
                  setName('')
                }}
              >
                取消
              </button>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-neutral-400">
              会先给你一个能跑的起始页（HTML / CSS / JS 三份文件），之后让 AI 改就行。
            </p>
          </div>
        ) : (
          <div className="flex gap-2">
            <button
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-neutral-900 py-2 text-xs text-white"
              onClick={() => setCreating(true)}
            >
              ＋ 新建作品
            </button>
            <button
              className="flex items-center justify-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-2 text-xs text-neutral-700 disabled:opacity-40"
              disabled={zipBusy}
              onClick={() => zipRef.current?.click()}
            >
              {zipBusy ? '导入中…' : '导入 zip'}
            </button>
            <input ref={zipRef} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => void onZip(e)} />
          </div>
        )}
      </div>

      {error && <div className="px-4 pb-2 text-[11px] leading-relaxed text-red-500">{error}</div>}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && <p className="px-4 py-6 text-xs text-neutral-400">读取中…</p>}
        {!loading && projects.length === 0 && (
          <div className="px-4 py-6 text-xs leading-relaxed text-neutral-400">
            还没有作品。
            <br />
            先建一个，再到对话里说「做一个 ……」，AI 会直接改这里的文件。
          </div>
        )}
        {projects.map((project) => (
          <div key={project.id} className="group flex items-start gap-2 px-3 py-2">
            <button className="min-w-0 flex-1 text-left" onClick={() => openSandbox(project.id)}>
              {renaming === project.id ? (
                <input
                  autoFocus
                  className="w-full rounded-md bg-neutral-100 px-2 py-1 text-sm outline-none"
                  value={renameText}
                  maxLength={40}
                  onChange={(e) => setRenameText(e.target.value)}
                  onBlur={() => void commitRename(project)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitRename(project)
                    if (e.key === 'Escape') setRenaming(null)
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <>
                  <div className="truncate text-sm text-neutral-800">{project.name}</div>
                  <div className="truncate text-[10px] text-neutral-400">
                    {project.entry} · {timeLabel(project.updatedAt)}
                  </div>
                </>
              )}
            </button>
            <button
              className="shrink-0 rounded px-1.5 py-1 text-[10px] text-neutral-400"
              onClick={() => startRename(project)}
            >
              改名
            </button>
            <button
              className="shrink-0 rounded p-1 text-neutral-400"
              onClick={() => void remove(project)}
              aria-label="删除作品"
            >
              <CloseIcon />
            </button>
          </div>
        ))}
      </div>

      <div className="max-h-[52vh] shrink-0 overflow-y-auto border-t border-neutral-100 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-2">
        <button
          className="flex w-full items-center justify-between gap-2 text-left"
          onClick={() => setModelOpen((v) => !v)}
        >
          <span className="shrink-0 text-[11px] text-neutral-600">玩具默认模型</span>
          <span className="min-w-0 flex-1 truncate text-right text-[10px] text-neutral-400">
            {modelOpen ? '收起' : toyModelLabel(config)}
          </span>
        </button>
        {modelOpen && (
          <div className="mt-2">
            <AuxModelPicker
              title="新作品默认用它"
              hint="单个作品可以在作品页顶部单独改，改完只影响那一个。这里留空就跟随当前对话。"
              value={config.sandboxModel}
              onChange={(next) => saveConfig({ sandboxModel: next })}
              current={config}
              showToggle={false}
            />
          </div>
        )}
        <div className="mt-2 border-t border-neutral-100 pt-2">
          <button
            className="flex w-full items-center justify-between gap-2 text-left"
            onClick={() => saveConfig({ sandboxRemoteImages: !config.sandboxRemoteImages })}
          >
            <span className="min-w-0 pr-2">
              <span className="block text-[11px] text-neutral-600">允许作品发网络图片</span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-neutral-400">
                打开后作品可以在 cl.ai 里直接给 https 图片地址，由 App 代为下载再交给模型（受 1.5 MB 与
                jpeg / png / webp 限制）。相当于让它指挥 App 访问任意外链，默认关闭。
              </span>
            </span>
            <span
              className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] ${
                config.sandboxRemoteImages ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-600'
              }`}
            >
              {config.sandboxRemoteImages ? '已开启' : '已关闭'}
            </span>
          </button>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-neutral-400">
          作品可以引外链，也可能把数据发到外面。别填密码和 Key。
        </p>
      </div>
    </div>
  )
}

/** 底部一行显示的当前玩具模型：选了就显示模型名，没选就是跟随对话 */
function toyModelLabel(config: ChatConfig): string {
  const picked = config.sandboxModel?.model?.trim()
  if (picked) return picked
  return `跟随对话 · ${config.model || '未选'}`
}

function timeLabel(ts: number): string {  const d = new Date(ts)
  const now = new Date()
  const sameYear = d.getFullYear() === now.getFullYear()
  const date = sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
  return `${date} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
