import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { SandboxFile, SandboxProject, SandboxSnapshot } from '@/db'
import { getRepo } from '@/db/runtime'
import { useApp } from '@/chat/store'
import { platform } from '@/platform'
import {
  bundleProject,
  formatBytes,
  normalizePath,
  SANDBOX_ERROR_TYPE,
  SANDBOX_READY_TYPE,
  type BundleResult,
} from '@/chat/sandbox'
import { importFiles } from '@/chat/sandbox-import'
import { buildFileTree, type FileTreeNode } from '@/chat/sandbox-tree'
import { projectZip, projectZipName } from '@/chat/sandbox-export'
import {
  BRIDGE_AI_CHUNK,
  BRIDGE_AI_DONE,
  BRIDGE_AI_ERROR,
  BRIDGE_FS_LIST_RESULT,
  BRIDGE_FS_READ_RESULT,
  BRIDGE_FS_OK,
  BRIDGE_KV_OK,
  BRIDGE_KV_RESULT,
  FS_MAX_TOTAL,
  parseSandboxCommandDetailed,
} from '@/chat/sandbox-bridge'
import {
  beginSandboxCall,
  endSandboxCall,
  resolveSandboxAiMessages,
  resolveSandboxTarget,
  runSandboxAi,
  takeSandboxQuota,
  type ResolvedSandboxMessage,
} from '@/chat/sandbox-ai'
import { ChevronLeftIcon, DownloadIcon, RefreshIcon } from './icons'
import Sheet from './Sheet'
import AuxModelPicker, { useProviderModels } from './aux-model-picker'
import BridgePicker from './BridgePicker'
import type { AuxiliaryModel, ChatConfig } from '@/chat/client'
import { resolveProtocol } from '@/chat/protocol'
import { reasoningEfforts } from '@/chat/reasoning/resolve'

/**
 * 全屏作品页。
 *
 * 一张 iframe 就是沙盒：`sandbox="allow-scripts"` 不给 same-origin，所以页面读不到
 * 聊天记录、拿不到 Key，也碰不了 localStorage；但**允许引外链**（用户明确要的），
 * 所以它确实可能把数据发出去——这是「沙盒」在这里的含义：隔离，不是内容审查。
 *
 * 预览用的是内存里的拼装结果（见 chat/sandbox.ts），不是磁盘上的文件；
 * 未保存的编辑也会进预览，切到「页面」时顺手落库。
 */
export default function SandboxView() {
  const projectId = useApp((s) => s.sandboxProjectId)
  const open = useApp((s) => s.sandboxOpen)
  if (!open || !projectId) return null
  return <Workspace key={projectId} projectId={projectId} />
}

function Workspace({ projectId }: { projectId: string }) {
  const closeSandbox = useApp((s) => s.closeSandbox)
  const [project, setProject] = useState<SandboxProject | null>(null)
  const [files, setFiles] = useState<SandboxFile[]>([])
  const [loading, setLoading] = useState(true)
  /**
   * 读到文件之后再挂 iframe（晚一帧）。
   * 面板还没量出高度的首帧就塞 srcDoc，页面按 0 高布局、之后也不会自己重排，
   * 实测「导入项目」时就是一片白 —— 等 180ms 再挂，先给个占位。
   */
  const [armed, setArmed] = useState(false)
  const [activePath, setActivePath] = useState('index.html')
  /** 未保存的编辑，按路径存：切文件不丢草稿，切到预览时统一落库 */
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [view, setView] = useState<'preview' | 'code' | 'model'>('preview')
  const [running, setRunning] = useState(true)
  const [runToken, setRunToken] = useState(0)
  const [errors, setErrors] = useState<string[]>([])
  const [cold, setCold] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [newPath, setNewPath] = useState('')
  const [fileError, setFileError] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [moveOpen, setMoveOpen] = useState(false)
  const [movePath, setMovePath] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [folderAdding, setFolderAdding] = useState(false)
  const [folderPath, setFolderPath] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [snapshots, setSnapshots] = useState<SandboxSnapshot[]>([])
  const config = useApp((s) => s.config)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const readyRef = useRef(false)
  const newPathRef = useRef<HTMLInputElement>(null)
  const activeRef = useRef(activePath)
  activeRef.current = activePath
  const revision = useApp((s) => s.sandboxRevision)
  /** 正在跑的玩具请求（reqId → controller），停止/重载/关页时要一起掐掉 */
  const abortsRef = useRef(new Map<string, AbortController>())
  const projectRef = useRef<SandboxProject | null>(null)
  const [aiBusy, setAiBusy] = useState(0)
  projectRef.current = project

  const load = async (keepPath?: string) => {
    const list = await getRepo().listSandboxProjects()
    const found = list.find((p) => p.id === projectId) ?? null
    const fs = found ? await getRepo().listSandboxFiles(found.id) : []
    setProject(found)
    setFiles(fs)
    const next = keepPath && fs.some((f) => f.path === keepPath) ? keepPath : (found?.entry ?? fs[0]?.path ?? 'index.html')
    setActivePath(next)
    setLoading(false)
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // 晚一帧挂 iframe：loading 结束（文件读齐、面板有高度了）再放行
  useEffect(() => {
    if (loading) {
      setArmed(false)
      return
    }
    const timer = window.setTimeout(() => setArmed(true), 180)
    return () => window.clearTimeout(timer)
  }, [loading])

  // 对话里的工具改过文件：丢掉未保存的草稿，重新读盘。AI 的版本优先——
  // 用户要的就是「我说话，它改」，这时候还拿旧草稿覆盖回去只会让人困惑。
  useEffect(() => {
    if (revision === 0) return
    setEdits({})
    void load(activeRef.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])

  const tree = useMemo(() => buildFileTree(files, project?.folders ?? []), [files, project?.folders])
  const toggleDir = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  const current = files.find((f) => f.path === activePath)
  /** 顶栏那一小块显示的模型：作品自己的 > 全局玩具模型 > 当前对话 */
  const projectModelLabel =
    project?.model?.model?.trim() ||
    (config.sandboxModel?.enabled ? config.sandboxModel.model?.trim() ?? '' : '') ||
    config.model
  const editorValue = edits[activePath] ?? current?.content ?? ''
  const dirty = current ? editorValue !== current.content : false

  /** 预览用文件：把未保存的编辑叠上去，所见即所存 */
  const previewFiles = useMemo(
    () => files.map((f) => (edits[f.path] !== undefined ? { ...f, content: edits[f.path] } : f)),
    [files, edits]
  )
  const bundle = useMemo(
    () => bundleProject(previewFiles, project?.entry ?? 'index.html'),
    [previewFiles, project?.entry]
  )

  /*
   * 预览文档：默认跟着 bundle，但有 AI 请求在途时先按住不换。
   * 作品里的 cl.ai 是「等一会儿才有回答」的，这几秒里若文件被改（AI 自己改的、
   * 或用户切了代码页编辑），bundle 一变 iframe 就重载，页面里等回答的回调全清掉——
   * 回答后来写回了记录，作品却一直转圈。等请求回来再换文档就没这问题。
   */
  const inFlightRef = useRef(0)
  const bundleRef = useRef(bundle)
  bundleRef.current = bundle
  const [shownBundle, setShownBundle] = useState(bundle)
  /*
   * 换文档就换元素：同一个 iframe 上改 srcDoc，浏览器会复用旧文档（启动脚本不再跑，
   * 看着就是白屏或还是上一页）。key 一变 React 换新元素，等于真重开一次。
   * 同一份 html 不动元素——动了等于白丢页面里的状态（比如刚打完的棋盘）。
   */
  const [docKey, setDocKey] = useState(0)
  const shownHtmlRef = useRef(shownBundle.html)
  const showDoc = useCallback((next: BundleResult) => {
    if (next.html === shownHtmlRef.current) return
    shownHtmlRef.current = next.html
    setShownBundle(next)
    setDocKey((n) => n + 1)
  }, [])
  useEffect(() => {
    if (inFlightRef.current === 0) showDoc(bundle)
  }, [bundle, showDoc])

  /** 把草稿落库；切预览、导出、返回前都调一次 */
  const commit = async (): Promise<SandboxFile[]> => {
    if (!project) return files
    const changed = Object.keys(edits).filter((path) => {
      const file = files.find((f) => f.path === path)
      return file && edits[path] !== file.content
    })
    if (changed.length === 0) return files
    for (const path of changed) {
      await getRepo().putSandboxFile(project.id, path, edits[path])
    }
    const fresh = await getRepo().listSandboxFiles(project.id)
    setFiles(fresh)
    setEdits({})
    return fresh
  }

  const toPreview = () => {
    setView('preview')
    void commit()
  }

  // 沙盒桥：作品里的 window.cl 发过来的请求。只认自己这个 iframe（event.source），
  // 别的渲染块（代码块、酒馆卡面板）没有这套能力。
  useEffect(() => {
    async function handle(event: MessageEvent) {
      if (event.source !== frameRef.current?.contentWindow) return
      /*
       * 回投绑定「发起请求的那个 window」，不是 frameRef.current。
       * 等模型这几秒里用户可能改了文件/切了视图 → iframe 重建 → frameRef 指向新的，
       * 回答发过去就没人认领，作品一直转圈（实测就是这样：记录写回了，页面没反应）。
       */
      const targetWindow = event.source as Window
      const reply = (payload: Record<string, unknown>) => {
        try {
          targetWindow.postMessage(payload, '*')
        } catch {
          // 那个窗口已经关了，回不回都无所谓
        }
      }

      const parsed = parseSandboxCommandDetailed(event.data)
      if (!parsed.ok) {
        // 格式不对 / 超限：回一句人话，别让作品在 SDK 里干等到超时（cl.ai 默认 120 秒）
        if (parsed.reject) reply({ __cl: BRIDGE_AI_ERROR, reqId: parsed.reject.reqId, message: parsed.reject.reason })
        return
      }
      const command = parsed.command
      const pid = projectRef.current?.id
      if (!pid) return

      if (command.kind === 'kv-get') {
        try {
          reply({ __cl: BRIDGE_KV_RESULT, reqId: command.reqId, value: await getRepo().getSandboxKv(pid, command.key) })
        } catch {
          reply({ __cl: BRIDGE_KV_RESULT, reqId: command.reqId, value: null })
        }
        return
      }

      if (command.kind === 'kv-set') {
        try {
          if (command.value === null) await getRepo().deleteSandboxKv(pid, command.key)
          else await getRepo().putSandboxKv(pid, command.key, command.value)
          reply({ __cl: BRIDGE_KV_OK, reqId: command.reqId })
        } catch (e) {
          reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        }
        return
      }

      if (command.kind === 'fs-write') {
        try {
          const path = normalizePath(command.path)
          if (!path) {
            reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: `路径不合法：${command.path}` })
            return
          }
          const existing = await getRepo().listSandboxFiles(pid)
          const total = existing.reduce((sum, file) => sum + file.content.length, 0)
          const before = existing.find((file) => file.path === path)?.content.length ?? 0
          if (total - before + command.content.length > FS_MAX_TOTAL) {
            reply({
              __cl: BRIDGE_AI_ERROR,
              reqId: command.reqId,
              message: '这个作品存的东西太多了（上限 20 MB），先删掉一些再写',
            })
            return
          }
          await getRepo().putSandboxFile(pid, path, command.content)
          useApp.getState().bumpSandbox()
          reply({ __cl: BRIDGE_FS_OK, reqId: command.reqId })
        } catch (e) {
          reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        }
        return
      }

      if (command.kind === 'fs-remove') {
        try {
          const path = normalizePath(command.path)
          if (path) await getRepo().deleteSandboxFile(pid, path)
          useApp.getState().bumpSandbox()
          reply({ __cl: BRIDGE_FS_OK, reqId: command.reqId })
        } catch (e) {
          reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        }
        return
      }

      if (command.kind === 'fs-read') {
        try {
          const all = await getRepo().listSandboxFiles(pid)
          const file = all.find((f) => f.path === command.path)
          reply({ __cl: BRIDGE_FS_READ_RESULT, reqId: command.reqId, content: file ? file.content : null })
        } catch (e) {
          reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        }
        return
      }


      if (command.kind === 'fs-list') {
        try {
          const all = await getRepo().listSandboxFiles(pid)
          const paths = all.filter((f) => f.path.startsWith(command.prefix)).map((f) => f.path).sort()
          reply({ __cl: BRIDGE_FS_LIST_RESULT, reqId: command.reqId, paths })
        } catch (e) {
          reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        }
        return
      }

      // 图片：data URL 直接拆；https 要设置里放行、由 App 代下（超限 / 不合法 / 下载失败都回人话）
      let messages: ResolvedSandboxMessage[]
      try {
        messages = await resolveSandboxAiMessages(command.messages, {
          allowRemote: Boolean(useApp.getState().config.sandboxRemoteImages),
        })
      } catch (e) {
        reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: e instanceof Error ? e.message : String(e) })
        return
      }

      const target = resolveSandboxTarget(useApp.getState().config, projectRef.current)
      if (!target) {
        reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: '还没配置可用的服务商 / Key' })
        return
      }
      const quota = takeSandboxQuota(pid)
      if (!quota.ok) {
        reply({
          __cl: BRIDGE_AI_ERROR,
          reqId: command.reqId,
          message: `这个作品一分钟内问得太多次了，${Math.ceil(quota.waitMs / 1000)} 秒后再试`,
        })
        return
      }
      if (!beginSandboxCall(pid)) {
        reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message: '上一轮还没结束，等它回来再问' })
        return
      }

      const controller = new AbortController()
      abortsRef.current.set(command.reqId, controller)
      setAiBusy((n) => n + 1)
      // 请求期间按住预览文档，别让文件变动把 iframe 换掉；回答送回后再放行
      inFlightRef.current += 1
      let text = ''
      // 作品接了会话：接管那条会话的下一轮、写完记账；否则还是独立一问一答
      const bridged = projectRef.current
      const bridgeSessionId = bridged?.model?.bridgeSessionId?.trim() ?? ''
      const request = { messages, system: command.system, temperature: command.temperature }
      try {
        if (bridged && bridgeSessionId) {
          /*
           * 走桥：作品接管这条会话的下一轮。
           * 前文用会话自己的方式接上，作品给的这几句接在末尾；回答记回会话。
           * 工具记录会带【工具记录·…非用户发言】前缀，模型不会把棋盘 JSON 当用户的话。
           */
          const answer = await useApp.getState().sendSandbox(
            messages,
            { sessionId: bridgeSessionId, projectId: bridged.id, projectName: bridged.name },
            {
              system: command.system,
              signal: controller.signal,
              onDelta: (delta) => {
                text += delta
                reply({ __cl: BRIDGE_AI_CHUNK, reqId: command.reqId, delta })
              },
            }
          )
          reply({ __cl: BRIDGE_AI_DONE, reqId: command.reqId, text: answer })
          // 回答先送回页面，再刷新聊天记录——反过来会让预览 iframe 重建、回调丢掉
          void useApp.getState().reloadTurns()
        } else {
          for await (const delta of runSandboxAi(target, request, controller.signal)) {
            text += delta
            reply({ __cl: BRIDGE_AI_CHUNK, reqId: command.reqId, delta })
          }
          reply({ __cl: BRIDGE_AI_DONE, reqId: command.reqId, text })
        }
      } catch (e) {
        const message = controller.signal.aborted ? '已取消' : e instanceof Error ? e.message : String(e)
        reply({ __cl: BRIDGE_AI_ERROR, reqId: command.reqId, message })
      } finally {
        abortsRef.current.delete(command.reqId)
        endSandboxCall(pid)
        setAiBusy((n) => Math.max(0, n - 1))
        inFlightRef.current = Math.max(0, inFlightRef.current - 1)
        // 请求都结束了，才把期间攒下的文件改动应用到预览
        if (inFlightRef.current === 0) showDoc(bundleRef.current)
      }
    }

    const handler = (event: MessageEvent) => {
      void handle(event)
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [showDoc])

  // 关掉作品页时，还在跑的模型请求也要停：没人收结果了，继续烧钱没意义
  useEffect(() => {
    const running = abortsRef.current
    return () => {
      running.forEach((controller) => controller.abort())
      running.clear()
    }
  }, [])

  // 错误与 load 通知：只认自己这个 iframe 发来的
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const data = event.data as { __cl?: string; message?: string; extra?: string } | null
      if (!data || typeof data.__cl !== 'string') return
      if (data.__cl === SANDBOX_READY_TYPE) {
        readyRef.current = true
        setCold(false)
        return
      }
      if (data.__cl !== SANDBOX_ERROR_TYPE) return
      const text = [data.message ?? '脚本出错', data.extra].filter(Boolean).join(' · ')
      setErrors((prev) => (prev.includes(text) ? prev : [text, ...prev].slice(0, 3)))
      // 顺手回喂：用户下一句说「修一下」时，模型能直接看到这条
      useApp.getState().reportSandboxError(text)
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [])

  // 4 秒还没 load：多半是外链断了 / 断网，给个提示而不是干瞪白屏
  useEffect(() => {
    if (view !== 'preview' || !running) return
    readyRef.current = false
    setCold(false)
    setErrors([])
    const timer = window.setTimeout(() => {
      if (!readyRef.current) setCold(true)
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [view, running, runToken, docKey])

  useEffect(() => {
    if (adding) newPathRef.current?.focus()
  }, [adding])

  const rerun = () => {
    abortsRef.current.forEach((controller) => controller.abort())
    abortsRef.current.clear()
    setErrors([])
    setCold(false)
    setRunning(true)
    setRunToken((n) => n + 1)
  }

  const stop = () => {
    abortsRef.current.forEach((controller) => controller.abort())
    abortsRef.current.clear()
    setRunning(false)
    setErrors([])
    setCold(false)
  }

  const exportHtml = async () => {
    if (!project) return
    try {
      const fresh = await commit()
      const latest = bundleProject(fresh, project.entry, { reporter: false })
      const filename = `${project.name.replace(/[\\/:*?"<>|]/g, '_') || '沙盒作品'}.html`
      await platform().exportTextFile(filename, latest.html, 'text/html;charset=utf-8')
      setNotice(
        latest.missing.length > 0
          ? `已导出，但缺 ${latest.missing.join('、')}，打开可能是空的`
          : '已导出为单个 HTML 文件，断网也能打开'
      )
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
    }
  }

  const exportZip = async () => {
    if (!project) return
    try {
      const fresh = await commit()
      await platform().exportBinaryFile(projectZipName(project.name), projectZip(fresh), 'application/zip')
      setNotice(`已导出完整作品（${fresh.length} 个文件）；对方在沙盒列表点「导入 zip」就能打开`)
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e))
    }
  }

  const addFile = async () => {
    if (!project) return
    const path = normalizePath(newPath)
    if (!path) {
      setFileError('路径不合法：不能以 / 开头、不能有 ..、最多 6 层')
      return
    }
    if (files.some((f) => f.path === path)) {
      setActivePath(path)
      setAdding(false)
      setNewPath('')
      setFileError(null)
      return
    }
    await getRepo().putSandboxFile(project.id, path, blankFor(path))
    await load(path)
    setAdding(false)
    setNewPath('')
    setFileError(null)
  }

  /** 往当前作品里放文件：图片/字体按 base64 存，文本按原文；同名覆盖（有历史可回滚） */
  const onUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target
    // 必须先取快照：input.value = '' 会把 FileList 一起清空
    const chosen = Array.from(input.files ?? [])
    input.value = ''
    if (!project || chosen.length === 0) return
    const result = await importFiles(chosen)
    if (!result.ok) {
      setNotice(result.error ?? '上传失败')
      return
    }
    const replaced = result.files.filter((file) => files.some((old) => old.path === file.path)).length
    for (const file of result.files) {
      await getRepo().putSandboxFile(project.id, file.path, file.content)
    }
    useApp.getState().bumpSandbox()
    setNotice(
      `已加入 ${result.files.length} 个文件${replaced > 0 ? `（${replaced} 个同名被覆盖，可在「历史」里找回）` : ''}`
    )
    await load(result.files[0].path)
  }

  /** 改路径 = 移动 / 重命名；历史里的 path 会一起改，回滚不会跑回老地方 */
  const doMove = async () => {
    if (!project || !current) return
    await commit()
    const to = normalizePath(movePath)
    if (!to) {
      setNotice('路径不合法：不能以 / 开头、不能有 ..、最多 6 层')
      return
    }
    if (to === current.path) {
      setMoveOpen(false)
      return
    }
    const ok = await getRepo().moveSandboxFile(project.id, current.path, to)
    if (!ok) {
      setNotice('目标文件已经存在，或原文件不见了')
      return
    }
    setMoveOpen(false)
    setNotice(`已移动 ${current.path} → ${to}`)
    useApp.getState().bumpSandbox()
    await load(to)
  }

  /** 应用内确认后再删：window.confirm 在部分 WebView 里会被直接吞掉 */
  const doRemoveFile = async (path: string) => {
    if (!project) return
    await getRepo().deleteSandboxFile(project.id, path)
    setConfirmDelete(null)
    setNotice(`已删除 ${path}`)
    await load()
  }

  const addFolder = async () => {
    if (!project) return
    const path = normalizePath(folderPath)
    if (!path) {
      setNotice('目录名不合法：不能以 / 开头、不能有 ..')
      return
    }
    const ok = await getRepo().addSandboxFolder(project.id, path)
    setFolderAdding(false)
    setFolderPath('')
    setNotice(ok ? `已建目录 ${path}` : `目录 ${path} 已经存在`)
    await load()
  }

  const removeDir = async (path: string) => {
    if (!project) return
    const ok = await getRepo().removeSandboxFolder(project.id, path)
    setNotice(ok ? `已删除空目录 ${path}` : `目录 ${path} 里还有东西，先把里面的文件移走`)
    await load()
  }

  /** 打开当前文件的历史：草稿先落库，历史里才有「刚才这一版」 */
  const openHistory = async () => {
    if (!project) return
    await commit()
    setSnapshots(await getRepo().listSandboxSnapshots(project.id, activeRef.current))
    setHistoryOpen(true)
  }

  const restore = async (snapshot: SandboxSnapshot) => {
    if (!project) return
    if (!window.confirm(`恢复到 ${timeLabel(snapshot.createdAt)} 的版本？当前内容会先存一版，随时能再恢复回来。`)) {
      return
    }
    const done = await getRepo().restoreSandboxSnapshot(project.id, snapshot.id)
    if (!done) return
    setHistoryOpen(false)
    setEdits({})
    await load(activeRef.current)
  }

  /** 改作品的模型 / 采样参数：存进项目本身，聊天怎么设都不影响它 */
  const patchModel = async (patch: Partial<NonNullable<SandboxProject['model']>>) => {
    if (!project) return
    const base = project.model ?? { baseUrl: '', model: '' }
    const next = { ...base, ...patch }
    // 「有没有配置过」不能只看模型名：接了桥的作品本来就不指定模型名，只看模型名会把桥一起清掉
    const configured = Boolean(next.model?.trim()) || Boolean(next.bridgeSessionId?.trim())
    const value = configured ? next : null
    await getRepo().setSandboxModel(project.id, value)
    setProject({ ...project, model: value ?? undefined })
  }

  /** 选模型（其余参数保留） */
  const pickModel = (next: AuxiliaryModel) => {
    const picked = next.model?.trim()
    void patchModel(
      picked ? { baseUrl: next.baseUrl?.trim() ?? '', model: picked } : { baseUrl: '', model: '' }
    )
  }

  if (loading) {
    return (
      <div className="absolute inset-0 z-50 flex items-center justify-center bg-white text-xs text-neutral-400">
        读取中…
      </div>
    )
  }

  if (!project) {
    return (
      <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-white px-6 text-center">
        <p className="text-sm text-neutral-600">这个作品不在了（可能被删掉了）</p>
        <button className="rounded-lg bg-neutral-900 px-4 py-2 text-xs text-white" onClick={closeSandbox}>
          返回
        </button>
      </div>
    )
  }

  return (
    <div className="absolute inset-0 z-50 flex flex-col bg-white">
      <header className="flex items-center gap-1.5 border-b border-neutral-100 px-2 pb-2 pt-[max(8px,env(safe-area-inset-top))]">
        <button className="rounded p-1.5 text-neutral-500" onClick={closeSandbox} aria-label="返回">
          <ChevronLeftIcon />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-neutral-900">{project.name}</div>
          <div className="flex items-center gap-1.5 text-[10px] text-neutral-400">
            <span className="truncate">
              {bundle.entry} · {formatBytes(bundle.bytes)}
            </span>
            <button
              className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] text-neutral-600"
              onClick={() => setView('model')}
            >
              {shortModel(projectModelLabel)}
            </button>
            {aiBusy > 0 && <span className="shrink-0 text-neutral-600">AI 中…</span>}
          </div>
        </div>
        <button
          className="flex shrink-0 items-center gap-1 rounded-lg border border-neutral-200 px-2 py-1.5 text-[11px] text-neutral-700"
          onClick={running ? stop : rerun}
        >
          <RefreshIcon />
          {running ? '停止' : '运行'}
        </button>
        <button
          className="flex shrink-0 items-center gap-1 rounded-lg bg-neutral-900 px-2 py-1.5 text-[11px] text-white"
          onClick={() => setExportOpen(true)}
        >
          <DownloadIcon />
          导出
        </button>
      </header>

      {(notice || bundle.missing.length > 0 || bundle.warnings.length > 0) && (
        <div className="border-b border-neutral-100 bg-amber-50 px-3 py-1.5 text-[10px] leading-relaxed text-amber-800">
          {notice && <div>{notice}</div>}
          {bundle.missing.length > 0 && (
            <div>引用了但不存在的文件：{bundle.missing.join('、')}（AI 写文件时会看到这条）</div>
          )}
          {bundle.warnings.slice(0, 3).map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1 flex-col">
        {view === 'preview' ? (
          !running ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
              <p className="text-xs text-neutral-400">已停止。页面里的脚本也跟着停了。</p>
              <button className="rounded-lg bg-neutral-900 px-4 py-2 text-xs text-white" onClick={rerun}>
                重新运行
              </button>
            </div>
          ) : !armed ? (
            <div className="flex min-h-0 flex-1 items-center justify-center bg-white text-[11px] text-neutral-400">
              正在准备预览…
            </div>
          ) : (
            <iframe
              ref={frameRef}
              key={`${runToken}-${docKey}`}
              title={`${project.name} 预览`}
              // 不给 allow-same-origin：拿不到父页面与存储；外链仍然放行（用户要求）
              sandbox="allow-scripts allow-forms allow-modals"
              srcDoc={shownBundle.html}
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          )
        ) : view === 'code' ? (
          <>
            {/* 文件树：目录可折叠，点目录的 + 直接在里面新建 */}
            <div
              className="shrink-0 overflow-y-auto border-b border-neutral-100 px-2 py-1"
              style={{ maxHeight: '32vh' }}
            >
              {tree.length === 0 && <p className="py-2 text-center text-[11px] text-neutral-400">还没有文件</p>}
              {tree.map((node) => (
                <TreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  activePath={activePath}
                  collapsed={collapsed}
                  files={files}
                  edits={edits}
                  onToggle={toggleDir}
                  onPick={(path) => {
                    setActivePath(path)
                    setMoveOpen(false)
                  }}
                  onNewIn={(prefix) => {
                    setAdding(true)
                    setNewPath(prefix)
                    setFileError(null)
                  }}
                  onRemoveDir={(path) => void removeDir(path)}
                />
              ))}
              <div className="mt-1 flex gap-1.5 pb-0.5">
                <button
                  className="rounded-full border border-dashed border-neutral-300 px-2.5 py-1 text-[11px] text-neutral-500"
                  onClick={() => {
                    setAdding(true)
                    setNewPath('')
                    setFileError(null)
                  }}
                >
                  ＋ 文件
                </button>
                <button
                  className="rounded-full border border-dashed border-neutral-300 px-2.5 py-1 text-[11px] text-neutral-500"
                  onClick={() => {
                    setFolderAdding(true)
                    setFolderPath('')
                  }}
                >
                  ＋ 文件夹
                </button>
                <label className="cursor-pointer rounded-full border border-dashed border-neutral-300 px-2.5 py-1 text-[11px] text-neutral-500">
                  上传
                  <input type="file" multiple className="hidden" onChange={(e) => void onUpload(e)} />
                </label>
              </div>
              {folderAdding && (
                <div className="mb-1 flex gap-1.5">
                  <input
                    autoFocus
                    className="min-w-0 flex-1 rounded-md bg-neutral-100 px-2 py-1 font-mono text-[11px] outline-none"
                    placeholder="目录名，比如 css 或 photos/2026"
                    value={folderPath}
                    onChange={(e) => setFolderPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void addFolder()
                      if (e.key === 'Escape') setFolderAdding(false)
                    }}
                  />
                  <button className="rounded-md bg-neutral-900 px-2 text-[11px] text-white" onClick={() => void addFolder()}>
                    建
                  </button>
                </div>
              )}
            </div>

            {adding && (
              <div className="border-b border-neutral-100 px-2 py-1.5">
                <div className="flex gap-1.5">
                  <input
                    ref={newPathRef}
                    className="min-w-0 flex-1 rounded-md bg-neutral-100 px-2 py-1.5 font-mono text-[11px] outline-none"
                    placeholder="新文件，比如 game.js 或 css/main.css"
                    value={newPath}
                    onChange={(e) => setNewPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void addFile()
                      if (e.key === 'Escape') {
                        setAdding(false)
                        setNewPath('')
                      }
                    }}
                  />
                  <button className="rounded-md bg-neutral-900 px-3 text-[11px] text-white" onClick={() => void addFile()}>
                    建
                  </button>
                </div>
                {fileError && <div className="mt-1 text-[10px] text-red-500">{fileError}</div>}
              </div>
            )}

            {moveOpen && current && (
              <div className="border-b border-neutral-100 px-2 py-1.5">
                <div className="flex gap-1.5">
                  <input
                    className="min-w-0 flex-1 rounded-md bg-neutral-100 px-2 py-1.5 font-mono text-[11px] outline-none"
                    placeholder="新路径，比如 css/main.css"
                    value={movePath}
                    onChange={(e) => setMovePath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void doMove()
                      if (e.key === 'Escape') setMoveOpen(false)
                    }}
                  />
                  <button className="rounded-md bg-neutral-900 px-3 text-[11px] text-white" onClick={() => void doMove()}>
                    移动
                  </button>
                  <button
                    className="rounded-md border border-neutral-200 px-2 text-[11px] text-neutral-500"
                    onClick={() => setMoveOpen(false)}
                  >
                    取消
                  </button>
                </div>
                <p className="mt-1 text-[10px] text-neutral-400">移到别的目录只要写新路径，目录会自动建。</p>
              </div>
            )}

            <textarea
              className="min-h-0 w-full flex-1 resize-none bg-white p-3 font-mono text-[12px] leading-relaxed text-neutral-800 outline-none"
              value={editorValue}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => setEdits((prev) => ({ ...prev, [activePath]: e.target.value }))}
            />

            <div className="flex items-center gap-2 border-t border-neutral-100 px-2 py-1.5 text-[10px] text-neutral-400">
              <span className="min-w-0 flex-1 truncate">
                {dirty ? '有未保存的修改 · 切到页面会自动保存' : '已保存'}
              </span>
              {current && (
                <button
                  className="rounded px-2 py-1 text-[10px] text-neutral-500"
                  onClick={() => void openHistory()}
                >
                  历史
                </button>
              )}
              {current && (
                <button
                  className="rounded px-2 py-1 text-[10px] text-neutral-500"
                  onClick={() => {
                    setMovePath(current.path)
                    setMoveOpen(true)
                  }}
                >
                  移动
                </button>
              )}
              {current && (
                <button
                  className="rounded px-2 py-1 text-[10px] text-red-500"
                  onClick={() => activePath && setConfirmDelete(activePath)}
                >
                  删除文件
                </button>
              )}
              <button className="rounded px-2 py-1 text-[10px] text-neutral-500" onClick={() => void commit()}>
                保存
              </button>
            </div>
          </>
        ) : (
          <ModelPanel
            model={project.model}
            config={config}
            onPick={(next) => void pickModel(next)}
            onPatch={(patch) => void patchModel(patch)}
          />
        )}

        {errors.length > 0 && (
          <div className="max-h-24 shrink-0 overflow-y-auto border-t border-red-100 bg-red-50 px-3 py-1.5 text-[10px] leading-relaxed text-red-700">
            {errors.map((e) => (
              <div key={e}>{e}</div>
            ))}
          </div>
        )}

        {cold && !errors.length && (
          <div className="shrink-0 border-t border-amber-100 bg-amber-50 px-3 py-1.5 text-[10px] leading-relaxed text-amber-800">
            页面还没加载完。可能是断网，或者引用的外链（CDN）打不开。点「停止」再「运行」可以重试。
          </div>
        )}
      </div>

      <footer className="flex items-center justify-center gap-1 border-t border-neutral-100 py-1.5 pb-[max(8px,env(safe-area-inset-bottom))]">
        {(
          [
            ['preview', '页面'],
            ['code', '文件'],
            ['model', '模型'],
          ] as Array<['preview' | 'code' | 'model', string]>
        ).map(([key, label]) => (
          <button
            key={key}
            className={`rounded-full px-4 py-1.5 text-[11px] ${
              view === key ? 'bg-neutral-900 text-white' : 'text-neutral-500'
            }`}
            onClick={() => (key === 'preview' ? toPreview() : setView(key))}
          >
            {label}
          </button>
        ))}
      </footer>

      {exportOpen && (
        <Sheet title="导出这个作品" onClose={() => setExportOpen(false)}>
          <div className="space-y-2">
            <button
              className="w-full rounded-lg border border-neutral-200 p-3 text-left active:bg-neutral-50"
              onClick={() => {
                setExportOpen(false)
                void exportZip()
              }}
            >
              <span className="block text-xs text-neutral-800">完整 zip（推荐）</span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-neutral-400">
                所有文件原样打包，图片/字体都在。对方用「导入 zip」打开，换个素材就能玩。
              </span>
            </button>
            <button
              className="w-full rounded-lg border border-neutral-200 p-3 text-left active:bg-neutral-50"
              onClick={() => {
                setExportOpen(false)
                void exportHtml()
              }}
            >
              <span className="block text-xs text-neutral-800">单个 HTML</span>
              <span className="mt-0.5 block text-[10px] leading-relaxed text-neutral-400">
                引用过的文件全部内联，断网双击就能开；没有外部文件，不能再改素材。
              </span>
            </button>
          </div>
        </Sheet>
      )}

      {confirmDelete && (
        <Sheet title="删除文件" onClose={() => setConfirmDelete(null)}>
          <p className="text-xs leading-relaxed text-neutral-600">
            确定删除「{confirmDelete}」？
            {confirmDelete === project.entry && ' 这是入口页，删掉后预览会显示提示页。'}
            删除本身不进历史，删了就找不回来了。
          </p>
          <div className="mt-3 flex gap-2">
            <button
              className="flex-1 rounded-lg border border-neutral-200 py-2 text-xs text-neutral-600"
              onClick={() => setConfirmDelete(null)}
            >
              取消
            </button>
            <button
              className="flex-1 rounded-lg bg-red-500 py-2 text-xs text-white"
              onClick={() => void doRemoveFile(confirmDelete)}
            >
              删除
            </button>
          </div>
        </Sheet>
      )}

      {historyOpen && (
        <Sheet title={`${activePath} 的历史`} onClose={() => setHistoryOpen(false)}>
          {snapshots.length === 0 ? (
            <p className="py-4 text-center text-xs leading-relaxed text-neutral-400">
              还没有历史版本。每次改文件前都会自动留一版，最多留 10 版。
            </p>
          ) : (
            <div className="space-y-1">
              {snapshots.map((snapshot, index) => (
                <button
                  key={snapshot.id}
                  className="flex w-full items-start gap-2 rounded-lg border border-neutral-200 px-2.5 py-2 text-left active:bg-neutral-50"
                  onClick={() => void restore(snapshot)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] text-neutral-700">
                      {timeLabel(snapshot.createdAt)}
                      <span className="ml-2 text-[10px] text-neutral-400">
                        {formatBytes(snapshot.content.length)}
                      </span>
                      {index === 0 && <span className="ml-2 text-[10px] text-emerald-600">最近一版</span>}
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-neutral-400">
                      {snapshot.content.replace(/\s+/g, ' ').trim().slice(0, 60) || '（空文件）'}
                    </span>
                  </span>
                  <span className="shrink-0 text-[10px] text-neutral-500">恢复</span>
                </button>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </div>
  )
}

/** 新建文件时的空壳：HTML 给一张能渲染的最小骨架，其它类型留空 */
/** 文件树的一行：目录可折叠、右上有「+」在目录内新建，文件点一下就编辑 */
function TreeRow({
  node,
  depth,
  activePath,
  collapsed,
  files,
  edits,
  onToggle,
  onPick,
  onNewIn,
  onRemoveDir,
}: {
  node: FileTreeNode
  depth: number
  activePath: string
  collapsed: Set<string>
  files: SandboxFile[]
  edits: Record<string, string>
  onToggle: (path: string) => void
  onPick: (path: string) => void
  onNewIn: (prefix: string) => void
  onRemoveDir: (path: string) => void
}) {
  const open = !collapsed.has(node.path)
  const file = node.dir ? undefined : files.find((item) => item.path === node.path)
  const active = node.path === activePath
  const dirty = !node.dir && edits[node.path] !== undefined && edits[node.path] !== file?.content
  return (
    <div>
      <div
        className={`flex items-center gap-0.5 rounded-md py-0.5 ${
          active ? 'bg-neutral-900 text-white' : 'text-neutral-700'
        }`}
        style={{ paddingLeft: 2 + depth * 12 }}
      >
        <button
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px]"
          onClick={() => (node.dir ? onToggle(node.path) : onPick(node.path))}
        >
          <span className={`w-3 shrink-0 text-[10px] ${active ? 'text-white/60' : 'text-neutral-400'}`}>
            {node.dir ? (open ? '▾' : '▸') : '·'}
          </span>
          <span className="truncate">{node.name}</span>
          {file && (
            <span className={`ml-auto shrink-0 pl-1 text-[9px] ${active ? 'text-white/60' : 'text-neutral-400'}`}>
              {formatBytes(file.content.length)}
            </span>
          )}
          {dirty && <span className="shrink-0 text-[9px]">●</span>}
        </button>
        {node.dir && (
          <>
            <button
              className="shrink-0 rounded px-1 text-[12px] leading-none text-neutral-400"
              onClick={() => onNewIn(node.path + '/')}
              title={`在 ${node.path} 里新建`}
            >
              +
            </button>
            <button
              className="shrink-0 rounded px-1 text-[11px] leading-none text-neutral-400"
              onClick={() => onRemoveDir(node.path)}
              title={`删除空目录 ${node.path}`}
            >
              ×
            </button>
          </>
        )}
      </div>
      {node.dir &&
        open &&
        node.children.map((child) => (
          <TreeRow
            key={child.path}
            node={child}
            depth={depth + 1}
            activePath={activePath}
            collapsed={collapsed}
            files={files}
            edits={edits}
            onToggle={onToggle}
            onPick={onPick}
            onNewIn={onNewIn}
            onRemoveDir={onRemoveDir}
          />
        ))}
    </div>
  )
}

/**
 * 「模型」页：这个作品用哪个模型，以及它的采样参数。
 *
 * 为什么单独一页而不是塞顶栏：思考档位、温度、输出上限这些不是「看一眼」的东西，
 * 给它们半屏空间才看得清、点得准。
 */
function ModelPanel({
  model,
  config,
  onPick,
  onPatch,
}: {
  model: SandboxProject['model'] | undefined
  config: ChatConfig
  onPick: (next: AuxiliaryModel) => void
  onPatch: (patch: Partial<NonNullable<SandboxProject['model']>>) => void
}) {
  const baseUrl = model?.baseUrl?.trim() || config.baseUrl
  const modelId = model?.model?.trim() || config.model
  const protocol = resolveProtocol('auto', baseUrl)
  // 思考档位和上下文都要靠模型清单：不能只读缓存（首次打开缓存还是空的）
  const { models } = useProviderModels(config, baseUrl, true)
  const meta = useMemo(() => models.find((item) => item.id === modelId), [models, modelId])
  const efforts = useMemo(
    () => reasoningEfforts(protocol, baseUrl, modelId, meta),
    [protocol, baseUrl, modelId, meta]
  )

  const [temp, setTemp] = useState('')
  const [maxOut, setMaxOut] = useState('')
  useEffect(() => {
    setTemp(model?.temperature != null ? String(model.temperature) : '')
    setMaxOut(model?.maxTokens != null ? String(model.maxTokens) : '')
  }, [model?.temperature, model?.maxTokens])

  const commitTemp = () => {
    const text = temp.trim()
    if (!text) {
      onPatch({ temperature: undefined })
      return
    }
    const value = Number(text)
    if (!Number.isFinite(value)) return
    onPatch({ temperature: Math.min(2, Math.max(0, value)) })
  }

  const commitMax = () => {
    const text = maxOut.trim()
    if (!text) {
      onPatch({ maxTokens: undefined })
      return
    }
    const value = Math.round(Number(text))
    if (!Number.isFinite(value) || value <= 0) return
    onPatch({ maxTokens: Math.min(200_000, value) })
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <BridgePicker
        value={model?.bridgeSessionId}
        // 接了桥就不指定模型名：模型跟着那条对话走；断开时一并清空，让用户重新选
        onChange={(id) => onPatch({ bridgeSessionId: id, baseUrl: '', model: '' })}
      />

      {model?.bridgeSessionId?.trim() ? (
        /*
         * 沿用会话时不许换模型：它问的是那条会话，答的也该是那条会话的模型。
         * 想换就先把桥断开，再单独指定——两件事不能同时成立。
         */
        <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-2">
          <p className="text-[11px] text-neutral-600">沿用这条会话 · 模型跟它一致，不能单独换</p>
          <div className="mt-1.5 space-y-0.5 text-[10px] text-neutral-500">
            <p className="truncate">
              模型：<span className="text-neutral-800">{config.model || '（未设置）'}</span>
            </p>
            <p className="truncate" title={config.baseUrl}>
              地址：<span className="text-neutral-800">{config.baseUrl || '（未设置）'}</span>
            </p>
            {config.reasoningLevel && (
              <p>
                思考：<span className="text-neutral-800">{efforts.find((e) => e.id === config.reasoningLevel)?.label ?? config.reasoningLevel}</span>
              </p>
            )}
            {config.temperature != null && (
              <p>
                温度：<span className="text-neutral-800">{config.temperature}</span>
              </p>
            )}
            {config.maxTokens != null && (
              <p>
                上限：<span className="text-neutral-800">{config.maxTokens}</span>
              </p>
            )}
          </div>
          <p className="mt-1.5 text-[10px] leading-relaxed text-neutral-400">要换模型就先断开，再单独指定。</p>
        </div>
      ) : (
        <AuxModelPicker
          title="作品里调用 AI 时用它"
          hint="只影响这个作品：聊天用什么模型、全局默认是什么，都不受它影响。留空就跟着全局走。"
          value={model?.model ? { enabled: true, baseUrl: model.baseUrl, model: model.model } : undefined}
          onChange={onPick}
          current={config}
          showToggle={false}
        />
      )}

      {/* 接了会话就只有上面那份只读配置：下面的档位/温度是作品自己的，别混在一起 */}
      {!model?.bridgeSessionId?.trim() && (
        <div className="rounded-lg bg-neutral-50 p-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-neutral-600">思考</span>
          <span className="text-[10px] text-neutral-400">
            {efforts.length === 0 ? '这个模型不支持' : model?.reasoning ? '' : '跟服务商默认'}
          </span>
        </div>
        {efforts.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            <button
              className={`rounded-full px-2 py-0.5 text-[10px] ${
                !model?.reasoning ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
              }`}
              onClick={() => onPatch({ reasoning: undefined })}
            >
              默认
            </button>
            {efforts.map((option) => (
              <button
                key={option.id}
                className={`rounded-full px-2 py-0.5 text-[10px] ${
                  model?.reasoning === option.id ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
                }`}
                onClick={() => onPatch({ reasoning: option.id })}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        <label className="mt-3 flex items-center justify-between gap-2">
          <span className="text-xs text-neutral-600">温度</span>
          <input
            className="w-24 rounded-md border border-neutral-200 bg-white px-2 py-1 text-right text-[11px] outline-none"
            inputMode="decimal"
            placeholder="0.7（默认）"
            value={temp}
            onChange={(e) => setTemp(e.target.value)}
            onBlur={commitTemp}
          />
        </label>

        <label className="mt-2 flex items-center justify-between gap-2">
          <span className="text-xs text-neutral-600">单次输出上限</span>
          <input
            className="w-24 rounded-md border border-neutral-200 bg-white px-2 py-1 text-right text-[11px] outline-none"
            inputMode="numeric"
            placeholder="服务商默认"
            value={maxOut}
            onChange={(e) => setMaxOut(e.target.value)}
            onBlur={commitMax}
          />
        </label>

        <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-neutral-400">
          <span>模型上下文</span>
          <span>{meta?.contextLength ? `${Math.round(meta.contextLength / 1000)}k tokens` : meta ? '服务商未提供' : '未知'}</span>
        </div>

        <p className="mt-2 text-[10px] leading-relaxed text-neutral-400">
          这些只作用于 <code className="text-[10px]">window.cl.ai</code> 的请求：作品里每问一句都按这里算，
          聊天那边不受影响。清空输入框就是「用默认」。
        </p>
      </div>
      )}
    </div>
  )
}

/** 顶栏空间小：模型名只留最后一段，太长截断 */
function shortModel(name: string): string {  const tail = name.split('/').pop() ?? name
  return tail.length > 18 ? `${tail.slice(0, 17)}…` : tail
}

/** 历史列表用的时间：到秒，因为同一分钟里可能改了好几版 */function timeLabel(ts: number): string {
  const d = new Date(ts)
  const date = `${d.getMonth() + 1}/${d.getDate()}`
  return `${date} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(
    d.getSeconds()
  ).padStart(2, '0')}`
}

function blankFor(path: string): string {
  if (/\.html?$/i.test(path)) {
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${path.replace(/"/g, "'")}</title>
</head>
<body>

</body>
</html>
`
  }
  return ''
}
