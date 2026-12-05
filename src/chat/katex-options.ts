/**
 * KaTeX 渲染选项：一处生成，Markdown 内联路径与卡片 HTML 路径共用。
 *
 * 三件事在这里收口：
 * 1. `maxExpand`：默认 1000，29KB 级像素画美化包会撞「Too many expansions」。
 * 2. `macros`：美化包方言里的命令 KaTeX 没有（`\mbox`、`\vspace`、符号类），
 *    内置一份兼容宏包 + 允许用户自定义。**符号类垫片必须落回 `\text{字符}`**——
 *    KaTeX 的 text 模式不认数学符号命令，写成 `\blacktriangleleft → \bullet`
 *    在 `\textsf{…}` 里照样报 Undefined。
 * 3. `trust`：只按命令粒度放行 `\includegraphics`（美化包的头像/封面），
 *    `\href` / `\html*` 继续禁；且只认 http/https，杜绝 `javascript:`。
 */
import type { KatexOptions } from 'katex'

/**
 * 内置「美化包兼容宏包」。
 * 值的形态有讲究：能落到字符的写成 `\text{字符}`，数学/文本两种模式通吃。
 */
export const CARD_SHIM_MACROS: Record<string, string> = {
  // jlatexmath 有、KaTeX 没有
  '\\mbox': '\\text',
  '\\mathstrut': '\\vphantom{(}',
  // 吃掉参数、留一点不可见垂直空隙：不追求还原，只求别把整张卡红掉
  '\\vspace': '\\vphantom{#1}',
  '\\ovalbox': '\\fbox',
  '\\cdotp': '\\text{·}',
  // 符号类：KaTeX 只在数学模式认这两个，文本模式（美化包的主战场）必须走 \text
  '\\blacktriangleleft': '\\text{◀}',
  '\\blacktriangleright': '\\text{▶}',
}

/** 设置里的公式开关，全部可选、默认关（开了才有额外能力，也才有额外风险面） */
export interface LatexPrefs {
  /** 内置兼容宏包 */
  shim?: boolean
  /** 自定义宏：JSON 对象，或一行一个 \def / \newcommand */
  macros?: string
  /** 放行 \includegraphics 真图片 */
  images?: boolean
}

/**
 * 解析自定义宏。两种写法都收：
 * - JSON：`{"\\RR": "\\mathbb{R}"}`
 * - 行式：`\def\RR{\mathbb{R}}` / `\newcommand{\RR}{\mathbb{R}}`
 * 解析不出来的行直接跳过——宏写错不该让整条消息变红字。
 */
export function parseMacros(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  const raw = (text ?? '').trim()
  if (!raw) return out

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && k.startsWith('\\')) out[k] = v
        }
      }
    } catch {
      /* JSON 坏了就当没填 */
    }
    return out
  }

  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s || s.startsWith('%')) continue
    // \def\name#1{body} / \def\name{body}
    let m = /^\\def\s*\\([A-Za-z]+)\s*(#\d)?\s*\{([\s\S]*)\}$/.exec(s)
    if (m) {
      out[`\\${m[1]}`] = m[2] ? `${m[2]}${m[3]}` : m[3]
      continue
    }
    // \newcommand{\name}[n]{body}：参数个数由 body 里的 #1 自己决定，这里不用管 [n]
    m = /^\\(?:newcommand|renewcommand)\s*\{\\([A-Za-z]+)\}\s*(?:\[\d\])?\s*\{([\s\S]*)\}$/.exec(s)
    if (m) out[`\\${m[1]}`] = m[2]
  }
  return out
}

/** 把设置项折成 KaTeX 的 options（strict:false = 与生态一致的软失败，红字不炸整条消息） */
export function katexOptions(prefs?: LatexPrefs): KatexOptions {
  const macros: Record<string, string> = {}
  if (prefs?.shim) Object.assign(macros, CARD_SHIM_MACROS)
  Object.assign(macros, parseMacros(prefs?.macros))

  const opts: KatexOptions = {
    strict: false,
    maxExpand: 20000,
  }
  if (Object.keys(macros).length > 0) opts.macros = macros
  if (prefs?.images) {
    // 只认 http/https：\includegraphics{javascript:…} 之类的地址一律拒
    opts.trust = (ctx) => ctx.command === '\\includegraphics' && /^https?:\/\//i.test(ctx.url ?? '')
  }
  return opts
}
