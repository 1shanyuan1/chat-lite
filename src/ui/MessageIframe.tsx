import { useContext, useEffect, useRef, type CSSProperties } from 'react'
import { useApp } from '@/chat/store'
import { applyJsonPatch, readPointer } from '@/chat/variables'
import {
  BRIDGE_OK_RESULT,
  BRIDGE_VAR_RESULT,
  BRIDGE_ZOOM,
  injectBootstrap,
  parseBridgeMessage,
} from '@/chat/card-bridge'
import { executeStscript } from '@/chat/stscript'
import { stscriptApiFromStore } from '@/chat/th-runtime'
import { CardHeightContext } from '@/ui/CardFrame'

/**
 * 面板卡的 iframe 主体（不含窗口/控件）。
 *
 * 窗口、宽度、高度、缩放都由 CardFrame 负责；这里只把页面放进 iframe，
 * 并在字号变化时把值 postMessage 进去（documentElement zoom，文字重排）。
 * 高度 100% 填满 CardFrame 的窗口，卡内自己滚。
 */
export default function MessageIframe({
  html,
  sameOrigin = false,
  frameHeight,
}: {
  html: string
  sameOrigin?: boolean
  frameHeight?: number
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const ctxHeight = useContext(CardHeightContext)
  const cardHeight = frameHeight || ctxHeight
  const config = useApp((s) => s.config)
  const font = clamp(config.cardZoom?.font ?? 1, 0.25, 3)
  const fontRef = useRef(font)
  fontRef.current = font

  const applyFont = () => {
    frameRef.current?.contentWindow?.postMessage({ type: BRIDGE_ZOOM, font: fontRef.current }, '*')
  }

  useEffect(() => {
    const timer = window.setTimeout(applyFont, 80)
    return () => window.clearTimeout(timer)
  }, [font, html])

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      // 只认自己发出的 iframe 传来的消息
      if (event.source !== frameRef.current?.contentWindow) return
      const command = parseBridgeMessage(event.data)
      if (!command) return
      const state = useApp.getState()
      const sessionId = state.currentId
      const session = state.sessions.find((s) => s.id === sessionId)
      const reply = (type: string, reqId: string, value: unknown) =>
        frameRef.current?.contentWindow?.postMessage({ type, reqId, value: safeClone(value) }, '*')
      switch (command.type) {
        case 'cl-height':
          // 高度由 CardFrame 的窗口决定，这里不再自增高
          break
        case 'cl-send': {
          // 无会话时 send 自建并挂起始页预选的卡——开场面板可以"填完直接开始"
          void state.send(command.text)
          break
        }
        case 'cl-slash': {
          void executeStscript(command.command, stscriptApiFromStore())
          break
        }
        case 'cl-getvar': {
          const path = command.path.startsWith('/') ? command.path : `/${command.path}`
          reply(BRIDGE_VAR_RESULT, command.reqId, readPointer(session?.variables ?? {}, path))
          break
        }
        case 'cl-setvar': {
          if (!sessionId) break
          const path = command.path.startsWith('/') ? command.path : `/${command.path}`
          const { vars } = applyJsonPatch(session?.variables ?? {}, [
            { op: 'add', path, value: safeClone(command.value) },
          ])
          void useApp.getState().setSessionVariables(sessionId, vars as Record<string, unknown>)
          reply(BRIDGE_OK_RESULT, command.reqId, true)
          break
        }
      }
    }
    window.addEventListener('message', handler)
    return () => window.removeEventListener('message', handler)
  }, [])

  const frameStyle = {
    width: '100%',
    height: cardHeight ? `${cardHeight}px` : '100%',
    border: 'none',
    display: 'block',
    background: 'transparent',
    '--card-frame-h': cardHeight ? `${cardHeight}px` : '549px',
  } as CSSProperties

  return (
    <iframe
      ref={frameRef}
      className="card-body-frame"
      title="面板"
      sandbox={sameOrigin ? 'allow-scripts allow-same-origin' : 'allow-scripts'}
      srcDoc={injectBootstrap(html)}
      onLoad={applyFont}
      data-ch={String(cardHeight)}
      style={frameStyle}
    />
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100))
}

/** postMessage 只传可结构化克隆的数据；undefined/带函数的对象一律安全化 */
function safeClone(value: unknown): unknown {
  if (value === undefined) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}
