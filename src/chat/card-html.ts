import { defaultSchema, type Options as SanitizeOptions } from 'rehype-sanitize'
import { katexOptions, type LatexPrefs } from '@/chat/katex-options'

/**
 * 卡 HTML 的显示层安全管线（P2）。
 *
 * 面板卡把结构写在 HTML 里、样式写在 <style> 块和 style 属性里、行为写在 <script> 里。
 * 内联渲染只该要「结构与样式」，执行环境是 P4 沙箱 iframe 的专属——所以在字符串层：
 * 1. 剥 <script> 与事件属性（内联路径永远不带行为）；
 * 2. 中和危险 CSS（外链 url()、@import、position:fixed、expression）；
 * 3. 提取 <style> 块，把选择器重写进当前消息容器的作用域，避免污染全局 UI。
 *
 * 之后再走 rehype-raw + rehype-sanitize（元素/属性白名单）双保险。
 */

/** CSS 值层过滤：外链请求、定位劫持、动态表达式一律中和（浏览器会忽略无效值，不会破语法） */
function cssValueFilter(css: string): string {
  return css
    .replace(/@import[^;{}]*(;|$)/gi, '')
    .replace(/@charset[^;{}]*(;|$)/gi, '')
    .replace(/expression\s*\(/gi, 'x(')
    .replace(/(behavior|-moz-binding)\s*:[^;}]*;?/gi, '')
    .replace(/position\s*:\s*fixed/gi, 'position: static')
    // 外链/协议相对地址一律指向无效地址；卡内 data:image（表情差分等）放行
    .replace(/url\(\s*(['"]?)\s*(?!data:image\/)[^)]*?\1\s*\)/gi, 'url(about:invalid)')
}

/** 给每条规则的选择器加前缀；html/body/:root 直接映射到容器本身（面板卡常给 body 设底色） */
function prefixSelectors(header: string, prefix: string): string {
  return header
    .split(',')
    .map((raw) => {
      const sel = raw.trim()
      if (!sel) return sel
      if (/^(html|body|:root)$/i.test(sel)) return `.${prefix}`
      return `.${prefix} ${sel}`
    })
    .join(', ')
}

/** 递归下钻 @media/@supports，@keyframes 等原样保留 */
function scopeRules(css: string, prefix: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const braceStart = css.indexOf('{', i)
    if (braceStart < 0) {
      out += css.slice(i)
      break
    }
    let depth = 1
    let j = braceStart + 1
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') depth--
      j++
    }
    const header = css.slice(i, braceStart)
    const body = css.slice(braceStart + 1, j - 1)
    const at = header.trim()
    if (at.startsWith('@media') || at.startsWith('@supports')) {
      out += `${header}{${scopeRules(body, prefix)}}`
    } else if (at.startsWith('@')) {
      out += `${header}{${body}}`
    } else {
      out += `${prefixSelectors(header, prefix)}{${body}}`
    }
    i = j
  }
  return out
}

/** 把卡内 CSS 重写进 `.<scope>` 作用域，跟值过滤一套做完整 */
export function scopeCss(css: string, scope: string): string {
  if (!css.trim()) return ''
  return scopeRules(cssValueFilter(css), scope)
}

export interface CleanedHtml {
  /** 剥完脚本/样式块/事件属性后的正文，交给 markdown + rehype 渲染 */
  body: string
  /** 从 <style> 块收集到的 CSS（已做值过滤，未做作用域重写） */
  css: string
  /** 原文是否带 <script>（供 iframe 分支判断） */
  hasScript: boolean
}

/** 字符串层清洗：内联渲染路径的第一道网 */
export function cleanCardHtml(html: string): CleanedHtml {
  const hasScript = /<script[\s>]/i.test(html)
  let body = html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<\/?script\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  const cssParts: string[] = []
  body = body.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_match, cssText: string) => {
    cssParts.push(cssValueFilter(String(cssText)))
    return ''
  })
  // 内联 style 属性值过同一套过滤；引号内的双引号转回实体，避免破坏属性
  body = body.replace(/style\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (_match, dq?: string, sq?: string) => {
    const value = cssValueFilter(dq ?? sq ?? '').replace(/"/g, '&quot;')
    return `style="${value}"`
  })
  return { body, css: cssParts.join('\n'), hasScript }
}

/**
 * rehype-sanitize 的卡内容白名单：结构/文本/表格/折叠/表单件/受控 img 与 a。
 * <script>/<style>/<iframe> 不在表上；脚本进不来（字符串层已剥），样式块单独走作用域注入。
 */
export const cardSanitizeSchema: SanitizeOptions = {
  ...defaultSchema,
  tagNames: [
    'div', 'span', 'p', 'br', 'hr', 'blockquote', 'pre', 'code',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'b', 'i', 'em', 'strong', 'u', 's', 'small', 'sub', 'sup', 'mark', 'font',
    'ul', 'ol', 'li', 'dl', 'dt', 'dd',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'col', 'colgroup',
    'details', 'summary', 'figure', 'figcaption',
    // 面板卡的表单件：没有脚本时它们是惰性摆设，P4 iframe 化后才真正可交互
    'button', 'label', 'input', 'select', 'option', 'textarea', 'fieldset', 'legend',
    'img', 'a',
  ],
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'style', 'class', 'title', 'align', 'width', 'height', 'data-*'],
    img: [...(defaultSchema.attributes?.img ?? []), 'src', 'alt', 'width', 'height'],
    a: [...(defaultSchema.attributes?.a ?? []), 'href', 'target', 'rel'],
    input: ['type', 'value', 'placeholder', 'checked', 'disabled', 'min', 'max', 'step'],
    select: ['name', 'multiple', 'disabled'],
    option: ['value', 'selected', 'disabled'],
    textarea: ['name', 'rows', 'placeholder', 'disabled'],
    button: ['type', 'name', 'value', 'disabled'],
    font: ['color', 'size', 'face'],
    // remark-math 把公式写成 <code class="language-math math-inline">；
    // 默认白名单只留 language-*，会把 math-inline / math-display 洗掉，
    // 后续 rehype-katex 就分不清行内还是展示公式了。
    code: [...(defaultSchema.attributes?.code ?? []), ['className', /^math-/]],
    span: [...(defaultSchema.attributes?.span ?? []), ['className', /^math-/]],
    td: [...(defaultSchema.attributes?.td ?? []), 'colspan', 'rowspan', 'bgcolor'],
    th: [...(defaultSchema.attributes?.th ?? []), 'colspan', 'rowspan', 'bgcolor'],
  },
  protocols: {
    ...defaultSchema.protocols,
    // 作品入口卡片：模型写 [打开：xxx](sandbox://xxx)，由 Markdown 的 a 组件接管。
    // 普通聊天不过 sanitize，只有卡内容路径需要放行这个协议。
    href: [...(defaultSchema.protocols?.href ?? []), 'sandbox'],
    // 表情差分等卡内资源常走 data:image；img 的 data:text/html 无害（不执行）
    src: ['http', 'https', 'data'],
  },
}

/* ---------------- markdown → HTML 字符串（酒馆助手卡的消息渲染） ---------------- */

let htmlProc: { key: string; run: (md: string) => string } | null = null

/** 公式开关换了要重建管线（选项在 .use 时就烤进去了），所以缓存按开关取值分桶 */
async function getHtmlProc(latex?: LatexPrefs) {
  const key = JSON.stringify(latex ?? null)
  if (htmlProc && htmlProc.key === key) return htmlProc
  const { unified } = await import('unified')
  const remarkParse = (await import('remark-parse')).default
  const remarkMath = (await import('remark-math')).default
  const remarkRehype = (await import('remark-rehype')).default
  const rehypeRawPlugin = (await import('rehype-raw')).default
  const rehypeSanitizePlugin = (await import('rehype-sanitize')).default
  const rehypeKatex = (await import('rehype-katex')).default
  const toHtml = (await import('hast-util-to-html')).toHtml
  const proc = unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRawPlugin)
    .use(rehypeSanitizePlugin, cardSanitizeSchema)
    // KaTeX 必须在 sanitize 之后跑：生成的大量 span / MathML 不在白名单里，
    // 但它们是库自己的输出，可信；跑在前面会被洗成纯文本。
    .use(rehypeKatex, katexOptions(latex))
  htmlProc = { key, run: (md: string) => toHtml(proc.runSync(proc.parse(md))) }
  return htmlProc
}

/**
 * 酒馆助手卡的消息渲染成静态 HTML：全局脚本会接管这个 DOM（.mes_text），
 * 所以一次性出字符串交给 dangerouslySetInnerHTML，React 之后不再碰它。
 * sanitize 可关：TH 卡的协议标记要留给脚本处理，且这类卡本身已在同源信任模型下运行。
 * escapeProtocolTags：把协议占位符转成文本实体——HTML 解析会把无连字符自定义标签
 * 小写化，而脚本按原始驼峰大小写 grep innerHTML，必须以文本形态保住。
 */
export async function markdownToHtml(
  md: string,
  opts?: { sanitize?: boolean; escapeProtocolTags?: boolean; latex?: LatexPrefs }
): Promise<string> {
  const source = opts?.escapeProtocolTags
    ? md.replace(/<(\/?)StatusPlaceHolderImpl(\s*\/?)?>/gi, '&lt;$1StatusPlaceHolderImpl$2&gt;')
    : md
  const proc = await getHtmlProc(opts?.latex)
  if (opts?.sanitize === false) {
    const { unified } = await import('unified')
    const remarkParse = (await import('remark-parse')).default
    const remarkMath = (await import('remark-math')).default
    const remarkRehype = (await import('remark-rehype')).default
    const rehypeRawPlugin = (await import('rehype-raw')).default
    const rehypeKatex = (await import('rehype-katex')).default
    const toHtml = (await import('hast-util-to-html')).toHtml
    const rawProc = unified()
      .use(remarkParse)
      .use(remarkMath)
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRawPlugin)
      .use(rehypeKatex, katexOptions(opts?.latex))
    return toHtml(rawProc.runSync(rawProc.parse(source)))
  }
  return proc.run(source)
}

/**
 * 一条消息里可能同时有正文和整页 HTML（卡正则把【群聊页面】替换成 <bts>…</html>）。
 * iframe 只该拿页面本身：正文留在消息里；否则正文会占满窗口、把卡挤出视口，
 * 还会和卡片自己的 100dvh 互相喂，把高度推到上限。
 */
export function splitCardDocument(html: string): { before: string; page: string } {
  const bts = html.search(/<bts>/i)
  let start = -1
  if (bts >= 0) {
    const doc = html.indexOf('<!DOCTYPE', bts)
    const root = html.indexOf('<html', bts)
    start = doc >= 0 && (root < 0 || doc < root) ? doc : root
  } else {
    const doc = html.search(/<!DOCTYPE\s+html/i)
    const root = html.search(/<html[\s>]/i)
    start = doc > 0 ? doc : root > 0 ? root : -1
  }
  if (start <= 0) return { before: '', page: html }
  const before = html
    .slice(0, start)
    .replace(/```html\s*$/i, '')
    .replace(/<bts>\s*$/i, '')
    .trim()
  let page = html.slice(start)
  const end = page.lastIndexOf('</html>')
  if (end >= 0) page = page.slice(0, end + 7)
  if (!/<\/?html|<!doctype/i.test(page)) return { before: '', page: html }
  return { before, page }
}


/**
 * 卡正则有时只把单行 [发言] 换成一段 HTML，外面还留着模型写的 ```html 围栏。
 * 卡消息里这类围栏不是「代码示例」，是没拼完的面板：拆掉围栏，让下面的
 * cleanCardHtml / rehype-raw 按 HTML 渲染，而不是显示一屏源码。
 */
export function unwrapCardFence(html: string): string {
  const unfenced = html.replace(/```(?:html)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi, (whole, body: string) => {
    return /class="(?:message-block|log-entry|log-meta)|<div\b|<span\b|<p\b/i.test(body) ? body : whole
  })
  // 卡正则的替换串常带 4+ 空格缩进；Markdown 会把「缩进 + <div>」当成代码块。
  // 只对以标签开头的行去缩进，正文里真正的缩进代码不受影响。
  return unfenced.replace(/^[ \t]{4,}(?=<)/gm, '')
}
