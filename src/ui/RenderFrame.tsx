import { useEffect, useRef, useState } from 'react'
import { clampRenderHeight, parseRenderHeight } from '@/chat/render-doc'

/**
 * 渲染块的 iframe：纯沙箱、无桥、高度跟内容走。
 *
 * sandbox 只给 allow-scripts（不给 allow-same-origin）：文档跑在不透明源里，
 * 碰不到应用的 DOM / localStorage / API Key，通信只有高度上报一条。
 * 也不注入 card-bridge 的 bootstrap——那段会挂 getvar/setvar/send，
 * 是「用户主动导入的卡」才配有的能力，模型随手写的 HTML 不该有。
 */
export default function RenderFrame({
  doc,
  minHeight = 160,
  maxHeight = 2400,
  fill = false,
  title = '渲染预览',
  onBridge,
}: {
  doc: string
  minHeight?: number
  maxHeight?: number
  /** 全屏用：高度铺满容器，不再跟随内容 */
  fill?: boolean
  title?: string
  /**
   * 小页面发来的桥请求（目前只有 cl.ai）。只有开了「小页面调 AI」才会注入那段脚本，
   * 所以这里是可选：没开就永远不会有消息进来。
   * reply 只需要带 `__cl` 和内容，reqId 由这里补——iframe 不该自己拼协议。
   */
  onBridge?: (
    payload: Record<string, unknown> & { reqId: string },
    reply: (message: Record<string, unknown>) => void
  ) => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(minHeight)

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const value = parseRenderHeight(event.data)
      if (value !== null) {
        if (!fill) setHeight(clampRenderHeight(value, maxHeight))
        return
      }
      if (!onBridge || !event.data || typeof event.data !== 'object') return
      const payload = event.data as Record<string, unknown>
      if (typeof payload.reqId !== 'string' || typeof payload.__cl !== 'string') return
      const win = frameRef.current?.contentWindow
      onBridge(payload as Record<string, unknown> & { reqId: string }, (message) => {
        try {
          win?.postMessage({ ...message, reqId: payload.reqId }, '*')
        } catch {
          // iframe 已经没了，回不回去都无所谓
        }
      })
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [maxHeight, fill, onBridge])

  // 文档换了要重新等上报，否则会沿用上一条内容的高度
  useEffect(() => {
    setHeight(minHeight)
  }, [doc, minHeight])

  return (
    <iframe
      ref={frameRef}
      title={title}
      // 只给脚本，不给同源：拿不到父窗口、存储与密钥；也拿不到 top 导航
      sandbox="allow-scripts"
      srcDoc={doc}
      data-h={String(height)}
      style={{
        width: '100%',
        height: fill ? '100%' : `${height}px`,
        border: 'none',
        display: 'block',
        background: 'transparent',
        colorScheme: 'normal',
      }}
    />
  )
}
