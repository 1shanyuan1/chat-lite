import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import { useApp } from '@/chat/store'
import { parseFenceAi, runFenceAi } from '@/chat/fence-ai'
import { AUTO_RENDER_LIMIT, isRenderable, wrapRenderDocument } from '@/chat/render-doc'
import CodeBlock from '@/ui/CodeBlock'
import RenderFrame from '@/ui/RenderFrame'
import WidgetModelSheet from '@/ui/WidgetModelSheet'

/**
 * 消息上下文：这条消息是不是还在流式生成，以及本消息还剩几个自动渲染名额。
 * 流式期间不自动渲染——半截 HTML 反复重建 iframe 会白屏、闪烁、高度乱跳。
 */
export interface RenderContextValue {
  live: boolean
  slots: { used: number }
}
export const RenderContext = createContext<RenderContextValue>({ live: false, slots: { used: 0 } })

/** 从 hast 节点里取围栏语言与原文（react-markdown 的 pre 节点） */
function readFence(node: unknown): { lang?: string; code: string } {
  const el = node as
    | {
        children?: Array<{
          tagName?: string
          properties?: Record<string, unknown>
          children?: unknown[]
        }>
      }
    | undefined
  const codeEl = el?.children?.find((c) => c?.tagName === 'code')
  const className = codeEl?.properties?.className
  const list = Array.isArray(className) ? className.map(String) : typeof className === 'string' ? [className] : []
  const lang = list.find((c) => c.startsWith('language-'))?.slice('language-'.length)
  return { lang, code: textOf(codeEl) }
}

function textOf(node: unknown): string {
  const el = node as { type?: string; value?: string; children?: unknown[] } | undefined
  if (!el) return ''
  if (el.type === 'text') return el.value ?? ''
  if (Array.isArray(el.children)) return el.children.map(textOf).join('')
  return ''
}

/**
 * 工具栏上的小按钮：复用 .md-copy 的样式（卡片作用域 CSS 会改 button，这里必须自带样式）。
 * big 用于全屏顶栏——那是手机上唯一的出口，触控目标得够大（44px 起步），
 * 否则贴着状态栏的一小块区域按不准，看起来就像「点不动」。
 */
function BarButton({ children, onClick, big }: { children: string; onClick: () => void; big?: boolean }) {
  return (
    <button
      type="button"
      className="md-copy"
      style={
        big
          ? {
              opacity: 1,
              minHeight: 36,
              minWidth: 56,
              padding: '8px 14px',
              fontSize: 13,
              borderRadius: 10,
            }
          : { opacity: 1 }
      }
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/**
 * 围栏代码块：能渲染的（HTML / SVG）多一个「渲染」入口。
 *
 * 两种用法：
 * - 沉浸模式（设置里开）且消息已生成完：默认渲染，无边框、高度跟内容走，
 *   宽度破出气泡到消息区满宽；
 * - 其余情况：先看源码，点「渲染」在气泡里就地渲染，「放大」进全屏（带刷新与返回）。
 *
 * 渲染永远走沙箱 iframe（无桥），源码永远可回退——无感不等于不可控。
 */
export default function FencedBlock(props: ComponentProps<'pre'> & ExtraProps) {
  const { node, ...rest } = props
  const { lang, code } = readFence(node)
  const ctx = useContext(RenderContext)
  const immersive = useApp((s) => Boolean(s.config.immersiveRender))
  /** 开了「小页面调 AI」才注入桥；没开就是纯粹的静态渲染 */
  const fenceBridge = useApp((s) => Boolean(s.config.fenceBridge))
  const bubbles = useApp((s) => Boolean(s.config.bubbles))
  const theme = useApp((s) => (s.config.theme === 'dark' ? 'dark' : 'light'))
  const [choice, setChoice] = useState<'auto' | 'code' | 'render'>('auto')
  const [full, setFull] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const eligible = isRenderable(lang, code)
  /**
   * 自动渲染名额：一条消息最多 3 个块，按文档顺序先到先得。
   * 名额只在第一次真的渲染时领（ref 记住），流式期间不领——
   * 生成完 live 翻成 false 后，这里会重新判一次，那才是自动渲染的时机。
   */
  const claimed = useRef(false)
  const canAuto = eligible && !ctx.live && immersive
  const autoRender = claimed.current || (canAuto && ctx.slots.used < AUTO_RENDER_LIMIT)
  if (autoRender && !claimed.current) {
    claimed.current = true
    ctx.slots.used += 1
  }

  // 全屏时锁住背景滚动，退出时还原
  useEffect(() => {
    if (!full) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [full])

  const rendering = eligible && (choice === 'auto' ? autoRender : choice === 'render')
  const doc = useMemo(
    () => (rendering ? wrapRenderDocument(code, theme, { bridge: fenceBridge }) : ''),
    [rendering, code, theme, fenceBridge]
  )

  /**
   * 小页面的 cl.ai 落到这里。
   *
   * 桥只给「问一句、拿一段回答」：没有文件、没有会话变量、不能替你发消息，
   * 也不会在聊天记录里留痕。多块各自持有自己的 controller，互不打断；
   * 块被卸载时一起掐掉，免得后台还在烧。
   */
  const controllers = useRef(new Set<AbortController>())
  useEffect(() => {
    const set = controllers.current
    return () => {
      for (const controller of set) controller.abort()
      set.clear()
    }
  }, [])

  const handleBridge = useCallback(
    (payload: Record<string, unknown> & { reqId: string }, reply: (message: Record<string, unknown>) => void) => {
      const request = parseFenceAi(payload)
      if (!request) {
        reply({ __cl: 'cl-ai-error', message: '请求格式不对' })
        return
      }
      const controller = new AbortController()
      controllers.current.add(controller)
      const onDelta = (delta: string) => reply({ __cl: 'cl-ai-chunk', delta })
      const state = useApp.getState()
      const sessionId = state.currentId
      /*
       * 小页面也是装置：它就在这条会话里，问的那句就是下一轮，
       * 前文自然在、回答也留痕——这是「沿用会话」的本意。
       * 工具记录会带【来自小页面】前缀，模型不会把棋盘 JSON 当用户的话。
       * 还没建会话（空着的新对话）就退回独立问答——那时本来也没有前文可接。
       */
      const task = sessionId
        ? state.sendSandbox(
            request.messages,
            { sessionId, projectId: '', projectName: '小页面' },
            { system: request.system, signal: controller.signal, onDelta }
          )
        : runFenceAi(state.config, request, controller.signal, onDelta)
      void task
        .then((text) => {
          reply({ __cl: 'cl-ai-done', text })
          // 回答回去了再刷新记录，别让 iframe 在 DONE 之前重建
          if (sessionId) void useApp.getState().reloadTurns()
        })
        .catch((error) =>
          reply({
            __cl: 'cl-ai-error',
            message: controller.signal.aborted ? '已取消' : error instanceof Error ? error.message : String(error),
          })
        )
        .finally(() => controllers.current.delete(controller))
    },
    []
  )

  if (!eligible) return <CodeBlock {...props} />

  if (!rendering) {
    return (
      <CodeBlock
        {...rest}
        extra={
          <button
            type="button"
            className="md-copy"
            onClick={() => setChoice('render')}
            aria-label="渲染这段代码"
          >
            渲染
          </button>
        }
      />
    )
  }

  const bleed = immersive && bubbles ? 16 : 0
  // 高度以内容上报为准（首帧给个不跳变的高度）；沉浸模式的上限更松，所以「更无界」
  const initialHeight = 120
  const maxHeight = immersive
    ? Math.min(Math.round(window.innerHeight * 1.2), 2400)
    : Math.min(Math.round(window.innerHeight * 0.8), 1600)

  return (
    <div className="md-render" style={{ margin: '0.6em 0' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginBottom: 4 }}>
        <BarButton onClick={() => setChoice('code')}>源码</BarButton>
        <BarButton onClick={() => setReloadKey((n) => n + 1)}>刷新</BarButton>
        <BarButton onClick={() => setFull(true)}>放大</BarButton>
      </div>
      <div style={bleed ? { marginLeft: -bleed, marginRight: -bleed } : undefined}>
        <RenderFrame
          key={reloadKey}
          doc={doc}
          minHeight={initialHeight}
          maxHeight={maxHeight}
          onBridge={fenceBridge ? handleBridge : undefined}
        />
      </div>
      {full &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 60,
              display: 'flex',
              flexDirection: 'column',
              background: theme === 'dark' ? '#171717' : '#fff',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 12px',
                /*
                 * 全屏是 position:fixed;inset:0，铺到可视区最顶边。
                 * 手机（尤其 Android 15 的 edge-to-edge、带刘海/挖孔的屏）里，
                 * 最上面那一条是系统的状态栏/信息条，触点会被系统吃掉——
                 * 「返回」压在那儿就点不动。和顶栏同一套写法补上安全区。
                 */
                paddingTop: 'max(10px, env(safe-area-inset-top))',
                minHeight: 52,
                boxSizing: 'border-box',
                flexShrink: 0,
                borderBottom: '1px solid var(--color-neutral-200)',
              }}
            >
              <BarButton big onClick={() => setFull(false)}>返回</BarButton>
              <span style={{ flex: 1, fontSize: 12, color: 'var(--color-neutral-400)' }}>渲染预览</span>
              {fenceBridge && <BarButton big onClick={() => setModelOpen(true)}>模型</BarButton>}
              <BarButton big onClick={() => setReloadKey((n) => n + 1)}>刷新</BarButton>
            </div>
            {/* 底部同样让出手势条/导航栏的位置，免得内容里的按钮贴着屏底按不到 */}
            <div style={{ flex: 1, minHeight: 0, paddingBottom: 'env(safe-area-inset-bottom)' }}>
              <RenderFrame
                key={`full-${reloadKey}`}
                doc={doc}
                fill
                title="渲染预览（全屏）"
                onBridge={fenceBridge ? handleBridge : undefined}
              />
            </div>
            {modelOpen && createPortal(<WidgetModelSheet onClose={() => setModelOpen(false)} />, document.body)}
          </div>,
          document.body
        )}
    </div>
  )
}
