/**
 * 渲染块：把 markdown 围栏里的 HTML / SVG 变成能在气泡里跑的沙箱文档。
 *
 * 这里只放纯逻辑（认哪些围栏、怎么包成文档、高度怎么夹），DOM 部分在 ui/RenderFrame。
 *
 * 与「面板卡」的区别：
 * 1. **不带桥**。面板卡会注入 card-bridge 的 bootstrap（getvar / setvar / send / triggerSlash），
 *    卡是用户主动导入的，给桥合理；渲染块是模型随手写的一段 HTML，如果能改会话变量、
 *    能替用户发消息，性质就变了。这里只注入一个高度上报。
 * 2. **高度自适应**。卡是固定窗口内滚动，渲染块要跟着内容长高，所以高度必须上报。
 */

/** iframe → 宿主：内容高度。独立消息类型，和面板卡的 cl-height 不串线 */
export const RENDER_HEIGHT = 'cl-render-height'

/** 只认这几种围栏语言：完整文档语义，不需要转译 */
const RENDER_LANGS = new Set(['html', 'htm', 'xhtml', 'svg', 'xml'])

/** 单块上限：再大就不是「一条消息里的卡片」了，交给复制键 */
const MAX_CODE = 200_000

/**
 * 高度夹取：下限只留一条「确实有东西」的细缝（24px）——
 * 渲染块高度就该等于内容高度，留白比裁切更难看；上限防一条消息铺满好几屏。
 */
export const clampRenderHeight = (height: number, cap: number): number =>
  Math.min(Math.max(Math.round(height), 24), Math.max(120, Math.round(cap)))

/**
 * 这个围栏要不要给「渲染」入口。
 *
 * - 标了 html / svg 之类：认，模型自己声明的，直接信；
 * - 没标语言：要求开头就是文档特征（`<!doctype html` / `<html` / `<svg`），
 *   避免把 `a < b` 这种代码片段当成 HTML；
 * - 必须真的含标签，且不超过上限。
 */
export function isRenderable(lang: string | undefined, code: string): boolean {
  const body = code.trim()
  if (!body || body.length > MAX_CODE) return false
  if (!/<[a-zA-Z!/]/.test(body)) return false
  const key = (lang ?? '').trim().toLowerCase()
  if (key) return RENDER_LANGS.has(key)
  return /^<!doctype\s+html/i.test(body) || /^<html[\s>]/i.test(body) || /^<svg[\s>]/i.test(body)
}

/** 这条消息里该自动渲染几个（沉浸模式）：最多 3 个，超出的仍点按钮 */
export const AUTO_RENDER_LIMIT = 3

/**
 * 基础样式。画布策略只有一条：**内容永远按浅色渲染**。
 * 模型写的 HTML 基本都假设白底，强行跟随深色主题会让「自带浅色底的卡」变成浅底浅字。
 * 所以浅色主题下画布透明（和消息背景连成一片，这才是「无感」），
 * 深色主题下铺一块白画布（深色聊天里的白色预览块，和图片预览同一惯例）。
 */
const BASE_CSS = (theme: 'light' | 'dark') => `
html,body{margin:0;padding:0;background:${theme === 'dark' ? '#ffffff' : 'transparent'}}
html{overflow-x:hidden;overflow-y:auto;-webkit-text-size-adjust:100%;color-scheme:light}
body{
  color:#171717;
  font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-size:15px;line-height:1.6;word-break:break-word;
}
img,video,canvas,svg{max-width:100%;height:auto}
`

/** 高度上报：DOMContentLoaded + load + ResizeObserver 三路，任何一路先到都算数 */
const PROBE = `<script>(function(){
function post(){try{parent.postMessage({type:'${RENDER_HEIGHT}',height:Math.ceil(document.documentElement.getBoundingClientRect().height)},'*')}catch(e){}}
document.addEventListener('DOMContentLoaded',post)
window.addEventListener('load',post)
try{if(window.ResizeObserver){new ResizeObserver(post).observe(document.documentElement)}}catch(e){}
var t;window.addEventListener('resize',function(){clearTimeout(t);t=setTimeout(post,80)})
})()</script>`

/**
 * 最小可用的 AI 桥：只挂 `cl.ai`。
 *
 * 面板卡那套 bootstrap 会挂 getvar / setvar / send / triggerSlash——那些能改会话变量、
 * 能替用户发消息，只有「用户主动导入的卡」才配。小页面是模型随手写的 HTML，
 * 给它最多只到「问一句、拿一段回答」，别的一律不给。
 */
const AI_BRIDGE = `<script>(function(){
var seq=0,pending={},hosted=false
try{hosted=window.parent&&window.parent!==window}catch(e){hosted=false}
function post(p){try{window.parent.postMessage(p,'*')}catch(e){throw new Error('小页面桥不可用')}}
function invoke(payload,timeoutMs,onDelta){
  if(!hosted)return Promise.reject(new Error('这个页面要在 Chat Lite 的消息里打开才能用 AI'))
  return new Promise(function(resolve,reject){
    var reqId='f'+(++seq)
    var timer=setTimeout(function(){delete pending[reqId];reject(new Error('等主窗口回应超时'))},timeoutMs)
    pending[reqId]={resolve:resolve,reject:reject,timer:timer,onDelta:onDelta}
    payload.__cl='cl-ai';payload.reqId=reqId
    try{post(payload)}catch(e){clearTimeout(timer);delete pending[reqId];reject(e)}
  })
}
window.addEventListener('message',function(event){
  var data=event.data
  if(!data||typeof data.reqId!=='string')return
  var job=pending[data.reqId]
  if(!job)return
  if(data.__cl==='cl-ai-chunk'){if(job.onDelta){try{job.onDelta(String(data.delta||''))}catch(e){}}return}
  if(data.__cl==='cl-ai-error'){clearTimeout(job.timer);delete pending[data.reqId];job.reject(new Error(String(data.message||'模型调用失败')));return}
  if(data.__cl==='cl-ai-done'){clearTimeout(job.timer);delete pending[data.reqId];job.resolve(String(data.text||''))}
})
window.cl=window.cl||{}
window.cl.ai=function(input,opts){
  var messages=typeof input==='string'?[{role:'user',content:input}]:((input&&input.messages)||[])
  if(!messages.length)return Promise.reject(new Error('没有可发送的内容'))
  var onDelta=opts&&typeof opts.onDelta==='function'?opts.onDelta:null
  return invoke({
    messages:messages,
    system:(opts&&opts.system)||(input&&input.system)||undefined,
    temperature:(opts&&opts.temperature)||(input&&input.temperature)||undefined
  },120000,onDelta)
}
})()</script>`

/**
 * 没开「小页面调 AI」时放一个只会 reject 的替身。
 *
 * 不留空窗：模型写的页面基本都会 `cl.ai(...).then().catch()`，`window.cl` 直接不存在的话
 * 那一句会同步抛错，页面就卡在「问中…」不动了。给个明确理由，页面能自己把话显示出来。
 * 这个替身没有任何请求通道——关就是真的关。
 */
const AI_OFF = `<script>window.cl=window.cl||{};window.cl.ai=function(){return Promise.reject(new Error('小页面调 AI 还没开启：设置 → 小页面调 AI'))}</script>`

/** 把一段片段塞进 <head>：有 head 进 head，有 doctype 跟在 doctype 后，都没有就贴最前 */
function injectHead(html: string, snippet: string): string {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + snippet)
  const doctype = /^\s*<!DOCTYPE[^>]*>/i.exec(html)
  if (doctype) return html.slice(0, doctype[0].length) + snippet + html.slice(doctype[0].length)
  const htmlTag = /<html[^>]*>/i.exec(html)
  if (htmlTag) {
    const at = htmlTag.index + htmlTag[0].length
    return html.slice(0, at) + snippet + html.slice(at)
  }
  return snippet + html
}

/**
 * 包成一份能独立渲染的文档。
 *
 * 三种输入分开处理：
 * - 已经是完整文档（有 `<html` 或 doctype）：只往 head 里补 viewport / 基础样式 / 上报脚本，
 *   不改它的结构；
 * - 纯 `<svg>`：包一层 body，允许它按内容尺寸撑开；
 * - 其余片段：包进标准骨架。
 *
 * 基础样式只做四件事：去边距、透明底、跟随主题的文字色、媒体元素不溢出。
 * 不做任何「美化」——渲染块要看起来像消息的一部分，不是一张卡。
 */
export function wrapRenderDocument(
  code: string,
  theme: 'light' | 'dark' = 'light',
  opts?: { bridge?: boolean }
): string {
  const body = code.trim()
  const bridge = opts?.bridge ? AI_BRIDGE : AI_OFF
  const head = `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${BASE_CSS(theme)}</style>${PROBE}${bridge}`
  if (/<html[\s>]/i.test(body) || /<!doctype/i.test(body)) return injectHead(body, head)
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`
}

/** 宿主侧：只认自己的 iframe 发来的、形状正确的高度消息 */
export function parseRenderHeight(data: unknown): number | null {
  if (!data || typeof data !== 'object') return null
  const msg = data as Record<string, unknown>
  if (msg.type !== RENDER_HEIGHT) return null
  return typeof msg.height === 'number' && Number.isFinite(msg.height) && msg.height >= 0 ? msg.height : null
}
