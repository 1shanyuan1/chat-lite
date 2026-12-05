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
}: {
  doc: string
  minHeight?: number
  maxHeight?: number
  /** 全屏用：高度铺满容器，不再跟随内容 */
  fill?: boolean
  title?: string
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(minHeight)

  useEffect(() => {
    if (fill) return
    const handler = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return
      const value = parseRenderHeight(event.data)
      if (value === null) return
      setHeight(clampRenderHeight(value, maxHeight))
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [maxHeight, fill])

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
