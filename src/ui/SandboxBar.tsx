import { useEffect, useState } from 'react'
import { getRepo } from '@/db/runtime'
import { findPack } from '@/chat/packs'
import { useApp } from '@/chat/store'

/**
 * 输入框上方的一行：这条对话现在在改哪个作品。
 *
 * 放这里而不是藏在抽屉里，是因为「工具作用在哪个项目」必须一眼可见——
 * 模型改文件的时候，用户得知道它改的是不是自己想的那一个。点一下回到作品页。
 */
export default function SandboxBar() {
  const id = useApp((s) => s.sandboxProjectId)
  const creative = useApp((s) => s.config.creativeMode)
  const packId = useApp((s) => s.config.packId)
  const sandboxOpen = useApp((s) => s.sandboxOpen)
  const openSandbox = useApp((s) => s.openSandbox)
  const setDrawer = useApp((s) => s.setDrawer)
  const setDrawerTab = useApp((s) => s.setDrawerTab)
  const revision = useApp((s) => s.sandboxRevision)
  const [name, setName] = useState('')

  useEffect(() => {
    if (!id) {
      setName('')
      return
    }
    let alive = true
    void getRepo()
      .listSandboxProjects()
      .then((list) => {
        if (!alive) return
        const found = list.find((p) => p.id === id)
        setName(found?.name ?? '')
        // 上次的作品被删了：作用域要跟着清，否则工具会一直对着一个不存在的项目
        if (!found) useApp.getState().clearSandbox()
      })
      .catch(() => {
        if (alive) setName('')
      })
    return () => {
      alive = false
    }
  }, [id, revision])

  if (!creative || findPack(packId).id !== 'minimal' || sandboxOpen) return null

  const shell = 'mx-3 mb-1 flex items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-[10px]'

  // 创造模式开着但还没作品：这里必须提示，否则模型只能把整页代码贴进聊天
  if (!id) {
    return (
      <button
        className={`${shell} bg-amber-50 text-amber-700`}
        onClick={() => {
          setDrawer(true)
          setDrawerTab('sandbox')
        }}
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
        创造模式 · 说需求我来建
      </button>
    )
  }

  if (!name) return null

  return (
    <button
      className={`${shell} bg-neutral-100 text-neutral-500 active:text-neutral-800`}
      onClick={() => openSandbox(id)}
    >
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
      正在改：{name}
    </button>
  )
}
