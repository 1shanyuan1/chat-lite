import { useEffect, useState } from 'react'
import type { SandboxProject } from '@/db'
import { getRepo } from '@/db/runtime'
import { useApp } from '@/chat/store'
import { timeLabel } from '@/ui/rel-time'

/**
 * 气泡里的作品入口卡片。
 *
 * 模型写 `[打开：番茄钟](sandbox://番茄钟)`，Markdown 把这个协议拦下来交给这里。
 * 协议里既认名字也认 id：brief 里只给模型看名字，所以名字是主路径；
 * id 留给以后工具生成更精确的链接（同名作品不会认错）。
 *
 * 查不到就退回成链接文字——作品可能被删了，卡片不该变成一个点了没反应的东西。
 */
export default function SandboxCard({
  token,
  fallback,
}: {
  /** sandbox:// 后面那段，可能是作品名，也可能是 id */
  token: string
  fallback?: React.ReactNode
}) {
  const [row, setRow] = useState<(SandboxProject & { files: number }) | null>(null)
  const [missing, setMissing] = useState(false)
  const openSandbox = useApp((s) => s.openSandbox)

  useEffect(() => {
    const want = token.trim()
    if (!want) {
      setMissing(true)
      return
    }
    // 作品名带空格时 markdown 链接写不出来，模型可能漏写空格或写成 %20；
    // 比较时统一去掉空白，宁可认宽一点也别让卡片失效
    const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase()
    let alive = true
    void (async () => {
      try {
        const repo = getRepo()
        const list = await repo.listSandboxProjects()
        const found =
          list.find((p) => p.id === want) ??
          list.filter((p) => norm(p.name) === norm(want)).sort((a, b) => b.updatedAt - a.updatedAt)[0]
        if (!alive) return
        if (!found) {
          setMissing(true)
          return
        }
        setRow({ ...found, files: await repo.countSandboxFiles(found.id) })
      } catch {
        if (alive) setMissing(true)
      }
    })()
    return () => {
      alive = false
    }
  }, [token])

  if (missing) return <>{fallback}</>

  // 还在读库：先显示文字，不做骨架屏——一张卡片闪一下就变样子比不闪更晃眼
  if (!row) return <span className="text-neutral-400">{fallback}</span>

  return (
    <button
      className="my-1 flex w-full items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-2.5 py-2 text-left active:bg-neutral-100"
      onClick={() => openSandbox(row.id)}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-neutral-400 ring-1 ring-neutral-200">
        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.2">
          <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
          <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
          <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
          <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] leading-snug text-neutral-800">{row.name}</span>
        <span className="block truncate text-[10px] leading-snug text-neutral-400">
          {row.entry} · {row.files} 文件 · {timeLabel(row.updatedAt)}
        </span>
      </span>
      <span className="shrink-0 text-[10px] text-neutral-400">打开</span>
    </button>
  )
}
