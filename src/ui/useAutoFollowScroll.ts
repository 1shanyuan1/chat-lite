import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** 距底多少算「在底部」：DeepSeek chat-demo 用 40px */
const STICKY_THRESHOLD = 40

/**
 * 流式生成时的“跟随底部”控制，参考 DeepSeek 官方 chat-demo 的 MessageList。
 *
 * 关键不是距离阈值，而是**方向**：
 * - 用户向上滚动（scrollTop 变小）→ 停止跟随；
 * - 回到距底 40px 内 → 恢复跟随；
 * - 内容增高、布局变化只调用 scrollToBottom，不改变跟随状态。
 *
 * 这样正文边生成边往上滚时不会被拽回；同时新内容/异步渲染仍会自动补齐底部。
 */
export function useAutoFollowScroll({
  containerRef,
  contentRef,
  bottomRef: _bottomRef,
  enabled,
  turns,
  sessionKey,
}: {
  containerRef: RefObject<HTMLElement | null>
  contentRef: RefObject<HTMLElement | null>
  bottomRef: RefObject<HTMLElement | null>
  enabled: boolean
  turns: readonly unknown[]
  sessionKey: string | null
}) {
  const [autoFollow, setAutoFollow] = useState(true)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const touchingRef = useRef(false)
  const prevSession = useRef(sessionKey)
  const prevTurnCount = useRef(turns.length)

  const setFollow = useCallback((value: boolean) => {
    stickyRef.current = value
    setAutoFollow(value)
  }, [])

  const scrollToBottom = useCallback(() => {
    if (!enabled) return
    const container = containerRef.current
    if (!container || !stickyRef.current || touchingRef.current) return
    container.scrollTop = container.scrollHeight
    scrollTopRef.current = container.scrollTop
  }, [containerRef, enabled])

  const forceLatest = useCallback(() => {
    setFollow(true)
    const container = containerRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
      scrollTopRef.current = container.scrollTop
    }
  }, [containerRef, setFollow])

  // 滚动方向判断：只有用户主动上滚才退出跟随
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    scrollTopRef.current = container.scrollTop

    const onScroll = () => {
      const distance = container.scrollHeight - container.scrollTop - container.clientHeight
      const nearBottom = distance < STICKY_THRESHOLD
      if (nearBottom) {
        if (!stickyRef.current) setFollow(true)
      } else if (container.scrollTop < scrollTopRef.current) {
        if (stickyRef.current) setFollow(false)
      }
      scrollTopRef.current = container.scrollTop
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && stickyRef.current) setFollow(false)
    }
    // 触屏手势期间暂停程序追底，避免手势还没触发 scroll 就被新内容拽回去
    const onTouchStart = () => {
      touchingRef.current = true
    }
    let touchTimer = 0
    const onTouchEnd = () => {
      window.clearTimeout(touchTimer)
      touchTimer = window.setTimeout(() => {
        touchingRef.current = false
      }, 120)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    container.addEventListener('wheel', onWheel, { passive: true })
    container.addEventListener('touchstart', onTouchStart, { passive: true })
    container.addEventListener('touchend', onTouchEnd, { passive: true })
    container.addEventListener('touchcancel', onTouchEnd, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      container.removeEventListener('wheel', onWheel)
      container.removeEventListener('touchstart', onTouchStart)
      container.removeEventListener('touchend', onTouchEnd)
      container.removeEventListener('touchcancel', onTouchEnd)
      window.clearTimeout(touchTimer)
    }
  }, [containerRef, setFollow])

  // 内容/容器高度变化（图片、公式、卡片、键盘）时，按当前跟随状态补齐
  useEffect(() => {
    const content = contentRef.current
    const container = containerRef.current
    if (!content || !container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(container)
    return () => observer.disconnect()
  }, [contentRef, containerRef, scrollToBottom])

  // 切换会话：强制回到底部一次
  useEffect(() => {
    if (prevSession.current === sessionKey) return
    prevSession.current = sessionKey
    setFollow(true)
    const container = containerRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
      scrollTopRef.current = container.scrollTop
    }
  }, [sessionKey, containerRef, setFollow])

  // 新轮次：恢复跟随并到底；已有轮次内容增长：只按当前状态补追底
  useEffect(() => {
    const isNewTurn = turns.length > prevTurnCount.current
    prevTurnCount.current = turns.length
    if (isNewTurn) setFollow(true)
    scrollToBottom()
  }, [turns, scrollToBottom, setFollow])

  return { autoFollow, forceLatest }
}
