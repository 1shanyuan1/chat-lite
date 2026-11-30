import { useEffect, useRef, useState, type ComponentProps } from 'react'
import type { ExtraProps } from 'react-markdown'
import { copyText } from '@/ui/clipboard'

/**
 * Markdown 代码块：在 <pre> 外包一层定位容器，右上角放复制键。
 * 按钮放在 pre 外面，既不会进复制内容，也不会被代码的横向滚动带走。
 */
export default function CodeBlock(props: ComponentProps<'pre'> & ExtraProps) {
  const { node, children, ...rest } = props
  void node
  const ref = useRef<HTMLPreElement>(null)
  const [state, setState] = useState<'idle' | 'done' | 'fail'>('idle')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current)
    }
  }, [])

  const onCopy = async () => {
    const text = ref.current?.textContent ?? ''
    if (!text) return
    const ok = await copyText(text)
    setState(ok ? 'done' : 'fail')
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState('idle'), 1600)
  }

  return (
    <div className="md-code" style={{ position: 'relative' }}>
      <button
        type="button"
        className={`md-copy${state === 'done' ? ' is-done' : ''}`}
        // 位置与盒子尺寸走内联样式：卡片自带的作用域 CSS 常会统一定义 button，
        // 不能让它把复制键挤成整行或挪到别处。
        style={{
          position: 'absolute',
          top: 6,
          right: 6,
          zIndex: 1,
          display: 'inline-block',
          width: 'auto',
          height: 'auto',
          margin: 0,
        }}
        onClick={onCopy}
        aria-label={state === 'done' ? '已复制' : '复制代码'}
      >
        {state === 'done' ? '已复制' : state === 'fail' ? '复制失败' : '复制'}
      </button>
      <pre ref={ref} {...rest}>
        {children}
      </pre>
    </div>
  )
}
