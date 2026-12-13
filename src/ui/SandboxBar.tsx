import { useEffect, useState } from 'react'
import type { SandboxProject } from '@/db'
import { getRepo } from '@/db/runtime'
import { findPack } from '@/chat/packs'
import { starterFiles } from '@/chat/sandbox'
import { useApp } from '@/chat/store'
import { resolveSandboxMode } from '@/chat/sandbox-mode'
import { timeLabel } from '@/ui/rel-time'

/**
 * 输入框上方的作品列表：这条对话现在能改哪些作品、改的是哪一个。
 *
 * 原来是一行「正在改：xxx」。改列表是因为两件事：
 * 1. 创造模式下的第一个动作往往是「选哪个作品」，列表比抽屉少两层点击；
 * 2. 工具改错项目时，用户得能一眼看见还有别的项目存在。
 *
 * 只列名字、入口、文件数、最后改动——不列文件详情，那属于作品页。
 * 显示条件与原来一致：创造模式 + 极简包 + 没打开作品页（作品页盖全屏时它没意义）。
 */
type Row = SandboxProject & { files: number }

export default function SandboxBar() {
  const id = useApp((s) => s.sandboxProjectId)
  const globalOn = useApp((s) => s.config.creativeMode)
  const globalMode = useApp((s) => s.config.sandboxMode)
  const packId = useApp((s) => s.config.packId)
  const sandboxOpen = useApp((s) => s.sandboxOpen)
  const openSandbox = useApp((s) => s.openSandbox)
  const revision = useApp((s) => s.sandboxRevision)
  const session = useApp((s) => s.sessions.find((x) => x.id === s.currentId))
  const setSandboxMode = useApp((s) => s.setSandboxMode)
  const [rows, setRows] = useState<Row[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  // 列表折叠：作品多了别一直占着输入框上方那一大块。默认展开，收起后记住。
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem('cl.sandboxBarExpanded') !== '0'
    } catch {
      return true
    }
  })
  const toggleExpanded = () => {
    const next = !expanded
    setExpanded(next)
    try {
      localStorage.setItem('cl.sandboxBarExpanded', next ? '1' : '0')
    } catch {
      // 隐私模式下写不了就算了，不影响本次使用
    }
  }

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const repo = getRepo()
        const list = await repo.listSandboxProjects()
        // 数个数是单独的轻查询；直接拿 listSandboxFiles 会把整份内容读出来
        const withCounts = await Promise.all(
          list.map(async (p) => ({ ...p, files: await repo.countSandboxFiles(p.id) }))
        )
        if (!alive) return
        setRows(withCounts.sort((a, b) => b.updatedAt - a.updatedAt))
        setLoaded(true)
        // 上次的作品被删了：作用域要跟着清，否则工具会一直对着一个不存在的项目
        if (id && !list.some((p) => p.id === id)) useApp.getState().clearSandbox()
      } catch {
        if (alive) setLoaded(true)
      }
    })()
    return () => {
      alive = false
    }
  }, [id, revision])

  const mode = resolveSandboxMode(session, Boolean(globalOn), globalMode)
  if (mode === 'off' || findPack(packId).id !== 'minimal' || sandboxOpen) return null

  const create = async () => {
    if (busy) return
    setBusy(true)
    try {
      const used = new Set(rows.map((r) => r.name))
      let n = rows.length + 1
      while (used.has(`新作品 ${n}`)) n += 1
      const project = await getRepo().createSandboxProject(`新作品 ${n}`, 'index.html', starterFiles())
      openSandbox(project.id)
    } catch {
      // 建不出来就维持原样，别把错误条堆到输入框上方
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-3 mb-1 overflow-hidden rounded-lg border border-neutral-200 bg-neutral-50">
      {/* 权限模式：项目内锁住当前作品，跨项目由 AI 自己点名。写会话，不写全局。 */}
      <div className="flex items-center gap-1 border-b border-neutral-200 px-2 py-1">
        <span className="shrink-0 text-[10px] text-neutral-400">权限</span>
        {(['project', 'free'] as const).map((m) => (
          <button
            key={m}
            className={`rounded-full px-2 py-[3px] text-[10px] ${
              mode === m ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-500'
            }`}
            title={m === 'project' ? '工具只能改下面选中的这一个作品' : '工具可以改任意作品，由 AI 自己点名'}
            onClick={() => void setSandboxMode(m)}
          >
            {m === 'project' ? '在项目内' : '跨项目'}
          </button>
        ))}
        {rows.length > 0 && (
          <button
            className="ml-auto shrink-0 rounded px-1.5 py-[3px] text-[10px] text-neutral-400 active:bg-white"
            onClick={toggleExpanded}
            title={expanded ? '收起作品列表' : '展开作品列表'}
            aria-expanded={expanded}
          >
            {rows.length} 个作品 {expanded ? '▾' : '▸'}
          </button>
        )}
      </div>

      {expanded && rows.length > 0 && (
        <div className="max-h-[132px] overflow-y-auto">
          {rows.map((p) => {
            const active = p.id === id
            return (
              <button
                key={p.id}
                className={`flex w-full items-center gap-1.5 px-2 py-[5px] text-left ${
                  active ? 'bg-white' : 'active:bg-white'
                }`}
                onClick={() => openSandbox(p.id)}
                title={`${p.name} · ${p.entry}`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? 'bg-emerald-500' : 'bg-neutral-300'}`}
                />
                <span
                  className={`min-w-0 flex-1 truncate text-[11px] ${
                    active ? 'font-medium text-neutral-800' : 'text-neutral-500'
                  }`}
                >
                  {p.name}
                </span>
                <span className="max-w-[150px] shrink-0 truncate text-[10px] tabular-nums text-neutral-400">
                  {p.entry} · {p.files} 文件 · {timeLabel(p.updatedAt)}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {loaded && rows.length === 0 && (
        <p className="px-2.5 py-1 text-[10px] leading-relaxed text-amber-700">
          创造模式 · 还没有作品。在对话里说需求我来建，或者新建一个。
        </p>
      )}

      <button
        className="w-full border-t border-neutral-200 px-2 py-[5px] text-left text-[10px] text-neutral-500 active:bg-white disabled:opacity-50"
        onClick={() => void create()}
        disabled={busy}
      >
        ＋ 新建作品
      </button>
    </div>
  )
}
