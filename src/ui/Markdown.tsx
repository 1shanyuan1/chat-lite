import { useEffect, useMemo, useId, useState } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import type { PluggableList } from 'unified'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import rehypeKatex from 'rehype-katex'
import { applyDisplayRegex } from '@/chat/card-regex'
import { cleanCardHtml, scopeCss, cardSanitizeSchema, markdownToHtml, splitCardDocument, unwrapCardFence } from '@/chat/card-html'
import { normalizeLatexDelimiters } from '@/ui/latex'
import { katexOptions } from '@/chat/katex-options'
import { useApp } from '@/chat/store'
import type { SettingDoc } from '@/chat/settings'
import MessageIframe from '@/ui/MessageIframe'
import CardFrame from '@/ui/CardFrame'
import FencedBlock, { RenderContext } from '@/ui/FencedBlock'
import SandboxCard from '@/ui/SandboxCard'

/** sandbox:// 后面既可能是作品名也可能带编码；坏编码原样用，不要因此吞掉整条消息 */
function sandboxToken(href: string): string {
  const raw = href.slice('sandbox://'.length)
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * react-markdown 默认只放行 http / https / mailto 等，未知协议会被清成空串——
 * sandbox:// 在进到 a 组件之前就被洗掉了，卡片也就永远出不来。
 * 这里放它过去（a 组件会接管，不会变成真实链接），其它协议仍走默认清洗。
 */
function urlTransform(url: string): string {
  return url.startsWith('sandbox://') ? url : defaultUrlTransform(url)
}

/**
 * 两套 UI 共用的消息渲染器（App 与 AppNext 原本各有一份逐字重复的定义）。
 *
 * docs 传入时进入「卡内容渲染」路径：
 * 1. applyDisplayRegex：先过显示侧卡正则（[开场] 面板、[隐藏] 清理都发生在这里）；
 * 2. 内容带 <script> → MessageIframe 渲染；卡带酒馆助手全局脚本时 iframe 开同源
 *    （面板脚本由此能调主窗口的宿主函数，和酒馆的信任模型一致）；
 * 3. 酒馆助手卡（thMode）的消息用静态 HTML + ST 类名锚点（mes_block/mes_text）：
 *    全局脚本接管这块 DOM，React 不再参与；
 * 4. 普通卡：cleanCardHtml 剥脚本/提样式，<style> 块按 useId 作用域重写后注入，
 *    rehype-raw + rehype-sanitize 白名单渲染。
 * 存储的原文不动，变换全部发生在渲染时。
 */
export default function Markdown({
  content,
  className = 'md text-[16px] leading-[1.75]',
  docs,
  userName = '你',
  live = false,
}: {
  content: string
  className?: string
  docs?: SettingDoc[]
  userName?: string
  /** 这条消息还在流式生成：渲染块等生成完再自动渲染 */
  live?: boolean
}) {
  const isCard = Boolean(docs && docs.length > 0)
  const thMode = isCard && (docs ?? []).some((d) => (d.helperScripts?.length ?? 0) > 0)
  const scopeClass = useId().replace(/[^a-zA-Z0-9]/g, '')
  const panelLike = /<(div|table|section|main|iframe|style|bts)\b/i.test(content)
  // 公式开关走全局配置：设置里改完立刻对所有消息生效（不用重开会话）
  const latexPrefs = useApp((s) => s.config.latex)
  /**
   * 插件数组要稳定：react-markdown 按 props 身份决定要不要重跑整条管线，
   * 每次渲染都造新数组会让长消息在每次输入时重新解析一遍（宏还要重新解析）。
   */
  const rehypePlugins = useMemo<PluggableList>(() => {
    const katex: PluggableList[number] = [rehypeKatex, katexOptions(latexPrefs)]
    return isCard ? [rehypeRaw, [rehypeSanitize, cardSanitizeSchema], katex] : [katex]
  }, [isCard, latexPrefs])

  /** 渲染块上下文：流式状态 + 本消息的自动渲染名额（按内容重建） */
  const renderCtx = useMemo(() => ({ live, slots: { used: 0 } }), [content, live])

  const prepared = useMemo(() => {
    const display = isCard ? unwrapCardFence(applyDisplayRegex(content, docs ?? [], userName, thMode)) : content
    if (!isCard) {
      return { display, mode: 'plain' as const, body: normalizeLatexDelimiters(display), scopedCss: '' }
    }
    const cleaned = cleanCardHtml(display)
    return {
      display,
      mode: cleaned.hasScript ? ('iframe' as const) : ('card' as const),
      body: normalizeLatexDelimiters(cleaned.body),
      scopedCss: cleaned.css ? scopeCss(cleaned.css, scopeClass) : '',
    }
  }, [content, isCard, thMode, docs, userName, scopeClass])

  // 酒馆助手卡：渲染成静态 HTML（免 sanitize——协议标记留给全局脚本），后续 DOM 由脚本接管
  const [thHtml, setThHtml] = useState('')
  useEffect(() => {
    if (!thMode) return
    let alive = true
    void (async () => {
      try {
        const html = await markdownToHtml(prepared.body, {
          sanitize: false,
          escapeProtocolTags: true,
          latex: latexPrefs,
        })
        if (alive) setThHtml(html)
      } catch {
        if (alive) setThHtml('')
      }
    })()
    return () => {
      alive = false
    }
  }, [thMode, prepared.body, latexPrefs])

  // 面板脚本消息走 iframe：只把 <bts> 之后的页面放进 srcDoc，正文留在消息里。
  // 否则正文会占满 iframe 窗口，把卡挤出视口（也正是高度失控的来源之一）。
  if (prepared.mode === 'iframe') {
    const split = splitCardDocument(prepared.display)
    if (split.before.trim()) {
      return (
        <div>
          <Markdown content={split.before} className={className} docs={docs} userName={userName} />
          <CardFrame kind="iframe">
            <MessageIframe html={split.page} sameOrigin={thMode} />
          </CardFrame>
        </div>
      )
    }
    return (
      <CardFrame kind="iframe">
        <MessageIframe html={split.page} sameOrigin={thMode} />
      </CardFrame>
    )
  }

  // 酒馆助手卡：静态 HTML + ST 类名锚点（全局脚本按 .mes_text 定位消息）
  if (thMode) {
    const body = (
      <div className={`${className} mes_block`}>
        <div className="mes_text" dangerouslySetInnerHTML={{ __html: thHtml }} />
      </div>
    )
    return panelLike ? <CardFrame kind="html">{body}</CardFrame> : body
  }

  const body = (
    <div className={prepared.scopedCss ? `${className} ${scopeClass}` : className}>
      {prepared.scopedCss && <style>{prepared.scopedCss}</style>}
      <RenderContext.Provider value={renderCtx}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={rehypePlugins}
          urlTransform={urlTransform}
          components={{
            /* 超宽表格（长英文表头/单元格）在表内横滚，不撑破消息区 */
            table: ({ node, ...props }) => (
              <div className="overflow-x-auto">
                <table {...props} />
              </div>
            ),
            /* 代码块：复制键 + （HTML/SVG 时）渲染入口 */
            pre: FencedBlock,
            /* 作品入口：模型写 [打开：番茄钟](sandbox://番茄钟)，换成一张能点的卡片。
               普通链接保持原样——别在这里加 target，会改掉现有行为。 */
            a: ({ node, href, children, ...props }) => {
              if (typeof href === 'string' && href.startsWith('sandbox://')) {
                return <SandboxCard token={sandboxToken(href)} fallback={children} />
              }
              return (
                <a href={href} {...props}>
                  {children}
                </a>
              )
            },
          }}
        >
          {prepared.body}
        </ReactMarkdown>
      </RenderContext.Provider>
    </div>
  )
  return isCard && panelLike ? <CardFrame kind="html">{body}</CardFrame> : body
}
