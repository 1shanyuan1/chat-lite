import { cloneElement, createContext, isValidElement, useEffect, useRef, useState, type ReactNode } from 'react'

export const CardHeightContext = createContext(0)
import { useApp } from '@/chat/store'

/**
 * 面板卡的统一外壳。
 *
 * 以前只有 iframe 分支有窗口、边框和缩放；内联 HTML 面板是裸的，TH 卡又是另一套。
 * 现在窗口/宽度/高度/缩放都放在这里，卡的类型只决定壳里装什么（iframe 或 HTML）。
 *
 * - 宽度（layout）：改壳里内容的排版视口，超过 100% 时用底部 ‹ › 横移；
 * - 卡片（shell）：整张壳等比缩放；
 * - 高度：壳的高度（30–100% 屏高），超出在壳内滚；
 * - 字号：iframe 由桥 postMessage 进去；HTML 面板用 CSS zoom。
 */
export default function CardFrame({
  children,
  kind,
}: {
  children: ReactNode
  kind: 'iframe' | 'html'
}) {
  const config = useApp((s) => s.config)
  const saveConfig = useApp((s) => s.saveConfig)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [viewportH, setViewportH] = useState(() => window.innerHeight)
  const scrollRef = useRef<HTMLDivElement>(null)

  const font = clamp(config.cardZoom?.font ?? 1, 0.25, 3)
  const shell = clamp(config.cardZoom?.shell ?? 1, 0.25, 3)
  const widthPct = clamp(config.cardZoom?.width ?? 1, 0.5, 2.5)
  const heightPct = clamp(config.cardZoom?.height ?? 0.62, 0.3, 1)

  const cardHeight = Math.max(240, Math.round(viewportH * heightPct))
  const outerHeight = Math.round((cardHeight + 2) * shell)
  const visualWidth = widthPct * shell

  const setZoom = (patch: { font?: number; shell?: number; height?: number; width?: number }) =>
    saveConfig({ cardZoom: { ...config.cardZoom, ...patch } })

  useEffect(() => {
    const onResize = () => setViewportH(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return (
    <div className="w-full">
      <div className="mb-1 flex items-center justify-end text-[10px] text-neutral-400">
        <button
          className={`rounded-full px-2 py-0.5 active:bg-neutral-200 ${
            zoomOpen ? 'bg-neutral-800 text-white' : 'bg-neutral-100 text-neutral-500'
          }`}
          onClick={() => setZoomOpen((v) => !v)}
          aria-label="卡片缩放"
        >
          缩放 {Math.round(font * 100)}% · {Math.round(shell * 100)}%
        </button>
      </div>

      {zoomOpen && (
        <div className="mb-1.5 rounded-lg border border-neutral-200 bg-neutral-50/70 px-2 py-1">
          <ZoomRow
            label="字号"
            hint="卡内文字"
            value={font}
            min={0.25}
            max={3}
            step={0.1}
            onChange={(v) => setZoom({ font: v })}
            onReset={() => setZoom({ font: 1 })}
          />
          <ZoomRow
            label="宽度"
            hint="卡内排版"
            value={widthPct}
            min={0.5}
            max={2.5}
            step={0.1}
            onChange={(v) => setZoom({ width: v })}
            onReset={() => setZoom({ width: 1 })}
          />
          <ZoomRow
            label="卡片"
            hint="整张大小"
            value={shell}
            min={0.25}
            max={3}
            step={0.1}
            onChange={(v) => setZoom({ shell: v })}
            onReset={() => setZoom({ shell: 1 })}
          />
          <ZoomRow
            label="高度"
            hint="窗口高"
            value={heightPct}
            min={0.3}
            max={1}
            step={0.05}
            onChange={(v) => setZoom({ height: v })}
            onReset={() => setZoom({ height: 1 })}
            resetHint="点一下铺满屏"
          />
          {widthPct > 1 && (
            <p className="mt-0.5 text-[9px] leading-relaxed text-neutral-400">
              宽度超过 100% 时，用卡片下方「‹ ›」横移查看右侧。
            </p>
          )}
        </div>
      )}

      <div
        ref={scrollRef}
        style={{ overflowX: visualWidth > 1 ? 'auto' : 'visible', overflowY: 'hidden' }}
      >
        <div
          style={{
            width: `${visualWidth * 100}%`,
            height: outerHeight,
            margin: visualWidth < 1 ? '0 auto' : undefined,
            position: 'relative',
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: `calc(100% / ${shell})`,
              height: cardHeight + 2,
              transform: `scale(${shell})`,
              transformOrigin: 'top left',
              border: '1px solid rgba(0,0,0,0.12)',
              borderRadius: 12,
              overflow: 'hidden',
              background: '#fff',
              boxSizing: 'border-box',
            }}
          >
            {kind === 'html' ? (
              <div
                style={{
                  height: '100%',
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                  WebkitOverflowScrolling: 'touch',
                }}
              >
                <div style={{ zoom: font }}>{children}</div>
              </div>
            ) : (
              <CardHeightContext.Provider value={cardHeight}>
                <div style={{ height: '100%' }}>
                  {isValidElement(children)
                    ? cloneElement(children as React.ReactElement<{ frameHeight?: number }>, { frameHeight: cardHeight })
                    : children}
                </div>
              </CardHeightContext.Provider>
            )}
          </div>
        </div>
      </div>

      {visualWidth > 1 && (
        <div className="mt-1 flex items-center justify-between text-[10px] text-neutral-400">
          <button
            className="rounded-full bg-neutral-100 px-3 py-1 active:bg-neutral-200"
            onClick={() => scrollRef.current?.scrollBy({ left: -scrollRef.current.clientWidth * 0.8, behavior: 'smooth' })}
            aria-label="卡片左移"
          >
            ‹
          </button>
          <span>横向查看 · 宽 {Math.round(widthPct * 100)}%</span>
          <button
            className="rounded-full bg-neutral-100 px-3 py-1 active:bg-neutral-200"
            onClick={() => scrollRef.current?.scrollBy({ left: scrollRef.current.clientWidth * 0.8, behavior: 'smooth' })}
            aria-label="卡片右移"
          >
            ›
          </button>
        </div>
      )}
    </div>
  )
}

function ZoomRow({
  label,
  hint,
  value,
  min,
  max,
  step,
  onChange,
  onReset,
  resetHint = '点一下恢复 100%',
}: {
  label: string
  hint: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
  onReset: () => void
  resetHint?: string
}) {
  const pct = Math.round(value * 100)
  return (
    <div className="flex items-center gap-1.5 py-0.5">
      <span className="w-8 text-[10px] text-neutral-500">{label}</span>
      <button
        className="h-6 w-6 rounded-md border border-neutral-200 bg-white text-[13px] leading-none text-neutral-600 disabled:opacity-30"
        disabled={value <= min + 1e-6}
        onClick={() => onChange(value - step)}
        aria-label={`${label}减小`}
      >
        −
      </button>
      <button
        className="w-10 text-center text-[11px] tabular-nums text-neutral-700"
        onClick={onReset}
        title={resetHint}
      >
        {pct}%
      </button>
      <button
        className="h-6 w-6 rounded-md border border-neutral-200 bg-white text-[13px] leading-none text-neutral-600 disabled:opacity-30"
        disabled={value >= max - 1e-6}
        onClick={() => onChange(value + step)}
        aria-label={`${label}放大`}
      >
        +
      </button>
      <span className="ml-auto text-[9px] text-neutral-400">{hint}</span>
    </div>
  )
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value * 100) / 100))
}
