import type { SandboxFile } from '@/db'
import { SANDBOX_ERROR_TYPE, SANDBOX_READY_TYPE, withSandboxSdk } from './sandbox-bridge'

export { SANDBOX_ERROR_TYPE, SANDBOX_READY_TYPE }

/**
 * 沙盒项目的组装器。
 *
 * 沙盒里的 iframe 是 `sandbox="allow-scripts"`（不给 same-origin），此时文档的
 * base URL 是 about:srcdoc、origin 是 null——相对路径 `<link href="style.css">`、
 * `<script src="app.js">` 一律加载不了。所以「项目里有多个文件」这件事，必须
 * 在渲染前由这里拼成一张自包含的 HTML：
 *
 *   - 样式表 → <style>
 *   - 脚本   → <script>（内容里的 `</script` 转义掉）
 *   - 图片 / 媒体 → data URL
 *   - CSS 里的 url() 也跟着换
 *   - http(s) / data: / blob: / #锚点 原样保留（沙盒允许外链，见设置里的说明）
 *   - 引用了但项目里没有的文件记进 missing，回喂给模型比让它猜有效得多
 *
 * 纯函数、不碰 DOM，selfcheck 里可以直接跑。
 */

const MAX_DEPTH = 8
/** 内联后单页的上限：超过这个体积 Android WebView 里重建 srcdoc 会明显卡顿 */
const MAX_BUNDLE_BYTES = 4 * 1024 * 1024

export interface BundleResult {
  html: string
  entry: string
  /** 引用了但项目里不存在的路径（去重、按出现顺序） */
  missing: string[]
  /** 能跑但可能不符合预期的点：module 脚本、多页跳转、无法内联的 url() */
  warnings: string[]
  /** 实际内联进单页的文件路径 */
  inlined: string[]
  bytes: number
  /** 超过体积上限：html 仍然产出，但调用方应该提示 */
  oversized: boolean
}

export interface BundleOptions {
  /**
   * 是否注入错误上报脚本。预览要（没有它白屏就无从知道），
   * 导出给别人时不要——那是沙盒的调试设施，不该跟着作品分发出去。
   */
  reporter?: boolean
}

/**
 * 归一化项目内的路径。返回 null 表示这个路径不合法（绝对路径、协议、越界、空）。
 * 路径一律用 `/` 分隔、不带开头的 `./` 或 `/`、不允许 `..` 越出项目根。
 */
export function normalizePath(raw: string): string | null {
  const s = String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
  if (!s) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null
  if (s.startsWith('//')) return null
  const parts: string[] = []
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    if (seg.includes('\0')) return null
    if (seg.length > 120) return null
    parts.push(seg)
  }
  if (parts.length === 0 || parts.length > 6) return null
  const path = parts.join('/')
  return path.length > 240 ? null : path
}

/** 引用是外部的（http/data/blob/锚点/查询）——保持原样，不参与内联 */
export function isExternalRef(ref: string): boolean {
  const s = String(ref ?? '').trim()
  if (!s) return true
  return (
    /^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('//') || s.startsWith('#') || s.startsWith('?')
  )
}

/** 把 fromPath 里的一个相对引用解析成项目内路径；外部引用或非法路径返回 null */
export function resolveRef(fromPath: string, ref: string): string | null {
  const raw = String(ref ?? '').trim()
  if (isExternalRef(raw)) return null
  const clean = raw.split('#')[0].split('?')[0]
  if (!clean) return null
  const base = normalizePath(fromPath)
  if (!base) return null
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/')) : ''
  const joined = clean.startsWith('/') ? clean.slice(1) : dir ? `${dir}/${clean}` : clean
  return normalizePath(joined)
}

/** 取标签属性值；没有这个属性返回 null */
function attrOf(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const m = re.exec(attrs)
  if (!m) return null
  return m[2] ?? m[3] ?? m[4] ?? ''
}

/** 改写标签属性值；没有就补一个。前导空格要一起保留，否则会把 `<img src` 拼成 `<imgsrc` */
function setAttr(attrs: string, name: string, value: string): string {
  const re = new RegExp(`((?:^|\\s)${name}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s>]+)`, 'i')
  if (re.test(attrs)) return attrs.replace(re, (_all, head: string) => `${head}"${value}"`)
  return `${attrs.trimEnd()} ${name}="${value}"`
}

function escAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
}

/** 这个路径是不是二进制资源（图片/字体/音视频）。上传与 zip 导入用它决定按 base64 还是文本存 */
export function isBinaryPath(path: string): boolean {
  const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
  return Boolean(MIME[ext]) && ext !== 'svg'
}

/** 二进制资源统一以 base64 存进文件表；这里转成 data URL */
function asDataUrl(path: string, content: string): string | null {
  const text = String(content ?? '')
  const trimmed = text.trim()
  if (/^data:[^,]*;base64,/i.test(trimmed) || /^data:[^,]+,/i.test(trimmed)) return trimmed
  const ext = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
  const mime = MIME[ext]
  if (!mime) return null
  const b64 = text.replace(/\s+/g, '')
  if (!b64 || b64.length > 2_800_000) return null
  return `data:${mime};base64,${b64}`
}

/** 预览页码的默认外壳：项目还没有 index.html 时显示，别给一张白屏 */
function shellPage(entry: string, reason: string): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escAttr(entry)}</title>
<style>
  html,body{margin:0;height:100%;background:#fafafa;color:#525252}
  body{display:flex;align-items:center;justify-content:center;padding:24px;
       font:14px/1.7 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
  div{max-width:22em;text-align:center}
  b{display:block;margin-bottom:6px;color:#171717;font-weight:500}
  code{background:#eee;border-radius:4px;padding:1px 4px;font-size:12px}
</style></head><body><div><b>${escAttr(reason)}</b>
需要 <code>${escAttr(entry)}</code> 作为入口页。让 AI 写一个，或者在「文件」里新建它。</div></body></html>`
}

/** 注入错误上报：脚本一报错就把消息 postMessage 给外层，预览页据此显示红条 */
const REPORTER = `<script>(function(){
  function send(message, extra){
    try{ parent.postMessage({ __cl: '${SANDBOX_ERROR_TYPE}', message: String(message), extra: extra || '' }, '*') }catch(e){}
  }
  window.addEventListener('error', function(e){
    if (e && e.target && e.target !== window && e.target.tagName) {
      send('资源加载失败：' + (e.target.src || e.target.href || e.target.tagName))
      return
    }
    send((e && e.message) || '脚本出错', (e && e.filename ? e.filename + ':' + e.lineno : ''))
  }, true)
  window.addEventListener('unhandledrejection', function(e){
    var r = e && e.reason
    send('未处理的 Promise 拒绝：' + ((r && r.message) || r))
  })
  window.addEventListener('load', function(){ try{ parent.postMessage({ __cl: '${SANDBOX_READY_TYPE}' }, '*') }catch(e){} })
})()</script>`

/** 把错误上报脚本塞到最前面：要早于项目自己的脚本执行才能捕获启动期错误 */
function injectReporter(html: string): string {
  if (html.includes(SANDBOX_READY_TYPE)) return html
  const head = /<head\b[^>]*>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + REPORTER + html.slice(at)
  }
  const doc = /<html\b[^>]*>/i.exec(html)
  if (doc) {
    const at = doc.index + doc[0].length
    return html.slice(0, at) + REPORTER + html.slice(at)
  }
  return REPORTER + html
}

/**
 * 成品的两段注入：`window.cl` SDK 永远带（导出的单文件里它会自己降级），
 * 错误上报只有预览才要（调试设施不该跟着作品分发）。
 */
function withRuntime(html: string, reporter: boolean): string {
  const withSdk = withSandboxSdk(html)
  return reporter ? injectReporter(withSdk) : withSdk
}

/**
 * 把项目拼成一张自包含的 HTML。entry 缺省 index.html。
 * 找不到入口时返回一张说明页（missing 里有 entry），不会抛。
 */
export function bundleProject(
  files: SandboxFile[],
  entry = 'index.html',
  options: BundleOptions = {}
): BundleResult {
  const reporter = options.reporter !== false
  const map = new Map<string, SandboxFile>()
  for (const file of files || []) {
    const path = normalizePath(file?.path ?? '')
    if (!path) continue
    map.set(path, { ...file, path })
  }

  const entryPath = normalizePath(entry) ?? 'index.html'
  const missing: string[] = []
  const warnings: string[] = []
  const inlined: string[] = []
  const seenWarn = new Set<string>()

  const warn = (message: string) => {
    if (seenWarn.has(message)) return
    seenWarn.add(message)
    warnings.push(message)
  }
  const noteMissing = (path: string) => {
    if (!missing.includes(path)) missing.push(path)
  }
  const markInlined = (path: string) => {
    if (!inlined.includes(path)) inlined.push(path)
  }

  const source = map.get(entryPath)
  if (!source) {
    noteMissing(entryPath)
    const html = withRuntime(shellPage(entryPath, '还没有入口页'), reporter)
    return {
      html,
      entry: entryPath,
      missing,
      warnings: ['项目里没有入口文件'],
      inlined: [],
      bytes: new TextEncoder().encode(html).length,
      oversized: false,
    }
  }

  /** CSS 里的 url() 也要换，按 CSS 文件自身所在目录解析 */
  const inlineCss = (css: string, fromPath: string, depth: number): string => {
    if (depth > MAX_DEPTH) {
      warn(`嵌套引用超过 ${MAX_DEPTH} 层，已停止展开：${fromPath}`)
      return css
    }
    return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, _quote: string, raw: string) => {
      const target = resolveRef(fromPath, raw)
      if (!target) return whole
      const file = map.get(target)
      if (!file) {
        noteMissing(target)
        return whole
      }
      const data = asDataUrl(target, file.content)
      if (!data) {
        warn(`url() 只能内联图片或字体：${target}`)
        return whole
      }
      markInlined(target)
      return `url(${data})`
    })
  }

  let out = source.content

  // 样式表
  out = out.replace(/<link\b([^>]*?)\/?>/gi, (tag: string, attrs: string) => {
    const rel = (attrOf(attrs, 'rel') ?? '').toLowerCase()
    if (!rel.split(/\s+/).includes('stylesheet')) return tag
    const raw = attrOf(attrs, 'href')
    if (!raw) return tag
    const target = resolveRef(entryPath, raw)
    if (!target) return tag
    const file = map.get(target)
    if (!file) {
      noteMissing(target)
      return tag
    }
    markInlined(target)
    const media = attrOf(attrs, 'media')
    return `<style data-src="${escAttr(target)}"${media ? ` media="${escAttr(media)}"` : ''}>\n${inlineCss(file.content, target, 1)}\n</style>`
  })

  // 脚本
  out = out.replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (tag: string, attrs: string, body: string) => {
    const raw = attrOf(attrs, 'src')
    if (!raw) return tag
    const target = resolveRef(entryPath, raw)
    if (!target) return tag
    const file = map.get(target)
    if (!file) {
      noteMissing(target)
      return tag
    }
    markInlined(target)
    if (/\btype\s*=\s*["']?module/i.test(attrs)) {
      warn(`${target} 是 module 脚本：跨文件 import 在内联后会失效，建议写成普通脚本`)
    }
    // 内容里出现 </script 会提前收尾，转义成合法且等价的写法
    const code = file.content.replace(/<\/script/gi, '<\\/script')
    const kept = attrs.replace(/\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '').trim()
    return `<script${kept ? ' ' + kept : ''} data-src="${escAttr(target)}">\n${code}\n</script>`
  })

  // 图片 / 媒体
  out = out.replace(/<(img|source|video|audio|track)\b([^>]*?)\/?>/gi, (tag: string, _name: string, attrs: string) => {
    const raw = attrOf(attrs, 'src')
    if (!raw) return tag
    const target = resolveRef(entryPath, raw)
    if (!target) return tag
    const file = map.get(target)
    if (!file) {
      noteMissing(target)
      return tag
    }
    const data = asDataUrl(target, file.content)
    if (!data) {
      warn(`${target} 不是可内联的图片或媒体（文件表只存文本与 base64）`)
      return tag
    }
    markInlined(target)
    return `<${_name}${setAttr(attrs, 'src', data)}${tag.trimEnd().endsWith('/>') ? '/>' : '>'}`
  })

  // a[href] 指向项目内页面：内联做不到，记一条，P2 交给桥切换入口
  out = out.replace(/<a\b([^>]*?)>/gi, (tag: string, attrs: string) => {
    const raw = attrOf(attrs, 'href')
    if (!raw) return tag
    const target = resolveRef(entryPath, raw)
    if (target && /\.html?$/i.test(target) && target !== entryPath) {
      warn(`多页跳转暂不支持：${target}（会 404，建议做成单页切换）`)
    }
    return tag
  })

  const html = withRuntime(out, reporter)
  const bytes = new TextEncoder().encode(html).length
  if (bytes > MAX_BUNDLE_BYTES) warn(`拼装后 ${(bytes / 1024 / 1024).toFixed(1)}MB，超出预览上限，可能卡顿`)

  return {
    html,
    entry: entryPath,
    missing,
    warnings,
    inlined,
    bytes,
    oversized: bytes > MAX_BUNDLE_BYTES,
  }
}

/** 中文提示用的体积文字 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 新建项目的默认文件：一张能看的起始页，而不是空白 */
export function starterFiles(): Array<{ path: string; content: string }> {
  return [
    {
      path: 'index.html',
      content: `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>新作品</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <h1>新作品</h1>
    <p>在对话里描述你想做的东西，创造模式里的 AI 会直接改这里的文件。</p>
    <button id="hello">点我一下</button>
    <p id="echo"></p>
  </main>
  <script src="app.js"></script>
</body>
</html>
`,
    },
    {
      path: 'style.css',
      content: `:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 24px;
  background: #fafafa;
  color: #262626;
  font: 15px/1.7 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}
main { max-width: 26em; text-align: center; }
h1 { font-size: 24px; font-weight: 500; margin: 0 0 8px; }
p { color: #737373; margin: 0 0 16px; }
button {
  border: 0; border-radius: 999px; padding: 8px 18px;
  background: #171717; color: #fff; font: inherit; font-size: 13px;
}
`,
    },
    {
      path: 'app.js',
      content: `var count = 0
document.getElementById('hello').addEventListener('click', function () {
  count += 1
  document.getElementById('echo').textContent = '点了 ' + count + ' 次'
})
`,
    },
  ]
}
