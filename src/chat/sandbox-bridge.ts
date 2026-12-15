/**
 * 沙盒桥：iframe 里的作品 ←postMessage→ 主窗口。
 *
 * 为什么要有这层：
 *   1. Key 不能进沙盒。作品要调模型，只能让主窗口代发（顺便做了「换服务商，所有玩具跟着换」）。
 *   2. sandbox 没有 same-origin，作品没有 localStorage。要记住记分/待办，只能放到项目的 KV 表里。
 *
 * 桥只在「作品预览」的 iframe 上生效：主窗口只需要认 event.source，别的渲染块（代码块、酒馆卡面板）
 * 一律没有这套能力——模型随手写的一段 HTML 不该能花用户的钱。
 */

/** 预览页的脚本错误（由注入的上报脚本发出） */
export const SANDBOX_ERROR_TYPE = 'cl-sandbox-error'
/** 页面 load 完成的通知，用来判断「是不是白屏」 */
export const SANDBOX_READY_TYPE = 'cl-sandbox-ready'

export const BRIDGE_AI = 'cl-ai'
export const BRIDGE_AI_CHUNK = 'cl-ai-chunk'
export const BRIDGE_AI_DONE = 'cl-ai-done'
export const BRIDGE_AI_ERROR = 'cl-ai-error'
export const BRIDGE_KV_GET = 'cl-kv-get'
export const BRIDGE_KV_SET = 'cl-kv-set'
export const BRIDGE_KV_RESULT = 'cl-kv-result'
export const BRIDGE_KV_OK = 'cl-kv-ok'
export const BRIDGE_FS_WRITE = 'cl-fs-write'
export const BRIDGE_FS_REMOVE = 'cl-fs-remove'
export const BRIDGE_FS_READ = 'cl-fs-read'
export const BRIDGE_FS_READ_RESULT = 'cl-fs-read-result'
export const BRIDGE_FS_LIST = 'cl-fs-list'
export const BRIDGE_FS_LIST_RESULT = 'cl-fs-list-result'
export const BRIDGE_FS_OK = 'cl-fs-ok'

import { isBinaryPath } from './sandbox-mime'

/** 一次请求最多带几条消息、多长；超了直接拒，别让一个玩具把上下文塞爆 */
export const AI_MAX_MESSAGES = 20
export const AI_MAX_MESSAGE_CHARS = 20_000
export const AI_MAX_TOTAL_CHARS = 60_000
export const AI_MAX_SYSTEM_CHARS = 8_000
/**
 * 图片单独算预算，不和文字共用 60k：
 * 单张 ≤ 2MB（base64 链接长度，约 1.5MB 原图）、一次最多 4 张、一次总量 ≤ 6MB。
 * 这里只做上限校验；超了必须回一条带原因的 cl-ai-error，不能静默丢（否则作品干等到超时）。
 */
export const AI_MAX_IMAGES = 4
export const AI_MAX_IMAGE_CHARS = 2_000_000
export const AI_MAX_IMAGE_TOTAL_CHARS = 6_000_000
export const AI_MAX_IMAGE_URL_CHARS = 2_048
export const KV_MAX_KEY = 120
export const KV_MAX_VALUE = 200_000
/** 作品自己写文件的上限：单文件 2MB 字符、整个项目 20MB 字符 */
export const FS_MAX_FILE = 2_000_000
export const FS_MAX_TOTAL = 20_000_000

export interface SandboxAiMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  /**
   * 图片引用：`data:image/(jpeg|png|webp);base64,...` 或 `https://...`。
   * 桥这一层只留地址；宿主再把它们解析成 {mime, data} 发给模型
   * （https 要用户在作品设置里打开开关，由 App 代下）。
   */
  images?: string[]
}

export interface SandboxAiRequest {
  kind: 'ai'
  reqId: string
  messages: SandboxAiMessage[]
  system?: string
  temperature?: number
}

export interface SandboxKvGet {
  kind: 'kv-get'
  reqId: string
  key: string
}

export interface SandboxKvSet {
  kind: 'kv-set'
  reqId: string
  key: string
  value: string | null
}

export interface SandboxFsWrite {
  kind: 'fs-write'
  reqId: string
  path: string
  /** 文本原文；encoding='base64' 时是纯 base64 文本 */
  content: string
  /** 'base64' = 作品传了 Blob / ArrayBuffer / 视图，SDK 已转成 base64 */
  encoding?: 'base64'
}

export interface SandboxFsRemove {
  kind: 'fs-remove'
  reqId: string
  path: string
}

export interface SandboxFsRead {
  kind: 'fs-read'
  reqId: string
  path: string
}

export interface SandboxFsList {
  kind: 'fs-list'
  reqId: string
  prefix: string
}

export type SandboxCommand =
  | SandboxAiRequest
  | SandboxKvGet
  | SandboxKvSet
  | SandboxFsWrite
  | SandboxFsRemove
  | SandboxFsRead
  | SandboxFsList

/**
 * 一条消息没通过校验时的回执信息。
 * channel 决定回哪种错误：两条通道的 Promise 都靠 cl-ai-error 的通用 reject 落地。
 */
export interface SandboxReject {
  channel: 'ai' | 'fs'
  reqId: string
  reason: string
}

export type SandboxParseResult =
  | { ok: true; command: SandboxCommand }
  /** reject 为 null：不是桥的消息或类型不认识，照旧静默丢弃 */
  | { ok: false; reject: SandboxReject | null }

function asText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  if (value.length > max) return null
  return value
}

const DATA_IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** 图片引用合法性：返回 null 表示可以，否则是给作品看的原因 */
function imageUrlProblem(url: string): string | null {
  if (url.startsWith('data:')) {
    const m = DATA_IMAGE_RE.exec(url)
    if (!m) return '图片只收 data:image/(jpeg|png|webp);base64,... 这种 data URL'
    if (m[2].length % 4 === 1) return '图片的 base64 不完整'
    if (url.length > AI_MAX_IMAGE_CHARS) return '单张图片太大了（上限 2MB，约 1.5MB 原图）'
    return null
  }
  if (/^https:\/\//i.test(url)) {
    if (url.length > AI_MAX_IMAGE_URL_CHARS) return '图片地址太长了'
    try {
      const parsed = new URL(url)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return '图片地址不合法（只收 https，不能带账号密码）'
      }
    } catch {
      return '图片地址不合法'
    }
    return null
  }
  return '图片只能是 data:image/(jpeg|png|webp);base64 或 https 地址'
}

/**
 * 消息的 content：字符串照旧；数组 = OpenAI 风格的内容片段
 * （只认 text 与 image_url，其余一律拒）。返回字符串 = 拒绝原因。
 */
function parseAiContent(value: unknown): { content: string; images: string[] } | string {
  if (typeof value === 'string') {
    if (value.length > AI_MAX_MESSAGE_CHARS) return `单条消息太长了（上限 ${AI_MAX_MESSAGE_CHARS} 字）`
    return { content: value, images: [] }
  }
  if (!Array.isArray(value)) return 'content 只能是字符串，或 [{type:"text"|"image_url",...}] 数组'
  if (value.length === 0) return 'content 数组不能是空的'
  const texts: string[] = []
  const images: string[] = []
  for (const part of value) {
    if (!part || typeof part !== 'object') return 'content 数组里有不是对象的片段'
    const row = part as Record<string, unknown>
    if (row.type === 'text') {
      if (typeof row.text !== 'string') return 'text 片段的 text 必须是字符串'
      texts.push(row.text)
      continue
    }
    if (row.type === 'image_url') {
      const raw = row.image_url
      const url =
        typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? (raw as Record<string, unknown>).url : null
      if (typeof url !== 'string' || !url) return 'image_url 片段缺少 url'
      const problem = imageUrlProblem(url)
      if (problem) return problem
      images.push(url)
      if (images.length > AI_MAX_IMAGES) return `一次最多带 ${AI_MAX_IMAGES} 张图片`
      continue
    }
    return `不认识的 content 片段类型：${typeof row.type === 'string' ? row.type.slice(0, 24) : '?'}`
  }
  const content = texts.join('\n')
  if (content.length > AI_MAX_MESSAGE_CHARS) return `单条消息太长了（上限 ${AI_MAX_MESSAGE_CHARS} 字）`
  return { content, images }
}

/**
 * 解析一条来自 iframe 的消息，附带「为什么被拒」。
 *
 * 形状不对、超限的 cl-ai / cl-fs-* 返回带原因的 reject——调用方要回一条人话，
 * 不然作品只能在 SDK 里等到超时（cl.ai 默认 120 秒），什么都诊断不出来。
 * 不是桥的消息、或类型不认识，仍然静默（reject=null）：沙盒里贴错代码不该让主窗口乱回包。
 */
export function parseSandboxCommandDetailed(data: unknown): SandboxParseResult {
  const ignore: SandboxParseResult = { ok: false, reject: null }
  if (!data || typeof data !== 'object') return ignore
  const raw = data as Record<string, unknown>
  const rejectTo = (channel: 'ai' | 'fs', reason: string): SandboxParseResult => {
    const reqId = asText(raw.reqId, 64)
    return reqId ? { ok: false, reject: { channel, reqId, reason } } : ignore
  }

  if (raw.__cl === BRIDGE_AI) {
    const reqId = asText(raw.reqId, 64)
    if (!reqId) return ignore
    const bad = (reason: string) => rejectTo('ai', reason)
    if (!Array.isArray(raw.messages) || raw.messages.length === 0) return bad('messages 不能为空')
    if (raw.messages.length > AI_MAX_MESSAGES) return bad(`一次最多 ${AI_MAX_MESSAGES} 条消息`)
    const messages: SandboxAiMessage[] = []
    let totalText = 0
    let totalImageChars = 0
    let imageCount = 0
    for (const item of raw.messages) {
      if (!item || typeof item !== 'object') return bad('messages 里有不是对象的项')
      const row = item as Record<string, unknown>
      const parsed = parseAiContent(row.content)
      if (typeof parsed === 'string') return bad(parsed)
      totalText += parsed.content.length
      if (totalText > AI_MAX_TOTAL_CHARS) return bad(`文字总量超了（上限 ${AI_MAX_TOTAL_CHARS} 字）`)
      for (const url of parsed.images) {
        imageCount += 1
        if (imageCount > AI_MAX_IMAGES) return bad(`一次最多带 ${AI_MAX_IMAGES} 张图片`)
        totalImageChars += url.length
        if (totalImageChars > AI_MAX_IMAGE_TOTAL_CHARS) {
          return bad(`这次请求的图片总量太大了（上限 ${AI_MAX_IMAGE_TOTAL_CHARS / 1_000_000}MB）`)
        }
      }
      const role = row.role === 'assistant' || row.role === 'system' ? row.role : 'user'
      messages.push(parsed.images.length ? { role, content: parsed.content, images: parsed.images } : { role, content: parsed.content })
    }
    const systemText = raw.system == null ? null : asText(raw.system, AI_MAX_SYSTEM_CHARS)
    if (raw.system != null && systemText == null) return bad(`system 太长了（上限 ${AI_MAX_SYSTEM_CHARS} 字）`)
    const system = systemText ?? undefined
    const temperature =
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? Math.min(2, Math.max(0, raw.temperature))
        : undefined
    return { ok: true, command: { kind: 'ai', reqId, messages, system, temperature } }
  }

  if (raw.__cl === BRIDGE_KV_GET) {
    const key = asText(raw.key, KV_MAX_KEY)
    const reqId = asText(raw.reqId, 64)
    return key && reqId ? { ok: true, command: { kind: 'kv-get', reqId, key } } : ignore
  }

  if (raw.__cl === BRIDGE_KV_SET) {
    const key = asText(raw.key, KV_MAX_KEY)
    const reqId = asText(raw.reqId, 64)
    if (!key || !reqId) return ignore
    if (raw.value === null) return { ok: true, command: { kind: 'kv-set', reqId, key, value: null } }
    const value = asText(raw.value, KV_MAX_VALUE)
    return value == null ? ignore : { ok: true, command: { kind: 'kv-set', reqId, key, value } }
  }

  if (raw.__cl === BRIDGE_FS_WRITE) {
    const reqId = asText(raw.reqId, 64)
    if (!reqId) return ignore
    const path = asText(raw.path, 200)
    if (!path) return rejectTo('fs', '路径不合法（不能为空，最多 200 字符）')
    // 作品不能改自己的代码：改了会让预览重载，还可能自己把自己写坏
    if (/\.(html?|css|js|mjs)$/i.test(path)) return rejectTo('fs', '不能改自己的 .html / .css / .js 文件')
    const encoding = raw.encoding == null ? 'text' : raw.encoding
    if (encoding !== 'text' && encoding !== 'base64') return rejectTo('fs', '不认识的 encoding（只有 text / base64）')
    const content = asText(raw.content, FS_MAX_FILE)
    if (content == null) {
      return rejectTo('fs', `文件太大了或内容不是字符串（单文件上限 ${FS_MAX_FILE / 1_000_000}MB 字符）`)
    }
    if (encoding === 'base64') {
      if (!isBinaryPath(path)) {
        return rejectTo('fs', '二进制只能写到图片 / 字体 / 音视频这类路径（例如 img/a.png）；文本文件请直接写字符串')
      }
      if (!BASE64_RE.test(content) || content.length % 4 === 1) {
        return rejectTo('fs', '二进制内容不是合法的 base64')
      }
      return { ok: true, command: { kind: 'fs-write', reqId, path, content, encoding: 'base64' } }
    }
    return { ok: true, command: { kind: 'fs-write', reqId, path, content } }
  }

  if (raw.__cl === BRIDGE_FS_REMOVE) {
    const path = asText(raw.path, 200)
    const reqId = asText(raw.reqId, 64)
    return path && reqId ? { ok: true, command: { kind: 'fs-remove', reqId, path } } : ignore
  }

  if (raw.__cl === BRIDGE_FS_READ) {
    const path = asText(raw.path, 200)
    const reqId = asText(raw.reqId, 64)
    return path && reqId ? { ok: true, command: { kind: 'fs-read', reqId, path } } : ignore
  }

  if (raw.__cl === BRIDGE_FS_LIST) {
    const prefix = raw.prefix == null ? '' : asText(raw.prefix, 200)
    const reqId = asText(raw.reqId, 64)
    return prefix != null && reqId ? { ok: true, command: { kind: 'fs-list', reqId, prefix } } : ignore
  }

  return ignore
}

/**
 * 解析一条来自 iframe 的消息。形状不对、超限、类型不认识一律返回 null（静默丢弃），
 * 这样沙盒里贴错代码不会把主窗口搞出莫名其妙的行为。
 *
 * 要给作品回错误原因时用 parseSandboxCommandDetailed。
 */
export function parseSandboxCommand(data: unknown): SandboxCommand | null {
  const result = parseSandboxCommandDetailed(data)
  return result.ok ? result.command : null
}

/**
 * 注入到每一个沙盒页面的 SDK：`window.cl`。
 *
 * 无桥环境（导出的单文件在别处打开）不会静默失败：ai() 会 reject 一句人话，
 * KV 退到 localStorage，至少「记住设置」还能用。
 */
export const SANDBOX_SDK = `<script>(function(){
  var seq = 0, pending = {}, mem = {}
  var hosted = false
  try { hosted = window.parent && window.parent !== window } catch (e) { hosted = false }

  function post(payload) {
    try { window.parent.postMessage(payload, '*') } catch (e) {
      throw new Error('沙盒桥不可用')
    }
  }

  function invoke(type, payload, timeoutMs, onDelta) {
    if (!hosted) return Promise.reject(new Error('这个作品要在 Chat Lite 的沙盒里打开才能用这个能力'))
    return new Promise(function (resolve, reject) {
      var reqId = 'r' + (++seq)
      var timer = setTimeout(function () {
        delete pending[reqId]
        reject(new Error('等主窗口回应超时'))
      }, timeoutMs)
      pending[reqId] = { resolve: resolve, reject: reject, timer: timer, onDelta: onDelta }
      payload.__cl = type
      payload.reqId = reqId
      try { post(payload) } catch (e) {
        clearTimeout(timer)
        delete pending[reqId]
        reject(e)
      }
    })
  }

  window.addEventListener('message', function (event) {
    var data = event.data
    if (!data || typeof data.reqId !== 'string') return
    var job = pending[data.reqId]
    if (!job) return
    if (data.__cl === '${BRIDGE_AI_CHUNK}') {
      if (job.onDelta) { try { job.onDelta(String(data.delta || '')) } catch (e) {} }
      return
    }
    if (data.__cl === '${BRIDGE_AI_ERROR}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.reject(new Error(String(data.message || '模型调用失败')))
      return
    }
    if (data.__cl === '${BRIDGE_AI_DONE}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.resolve(String(data.text || ''))
      return
    }
    if (data.__cl === '${BRIDGE_KV_RESULT}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.resolve(data.value === null || data.value === undefined ? null : String(data.value))
      return
    }
    if (data.__cl === '${BRIDGE_KV_OK}' || data.__cl === '${BRIDGE_FS_OK}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.resolve(true)
    }
    if (data.__cl === '${BRIDGE_FS_READ_RESULT}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.resolve(data.content)
      return
    }
    if (data.__cl === '${BRIDGE_FS_LIST_RESULT}') {
      clearTimeout(job.timer); delete pending[data.reqId]
      job.resolve(Array.isArray(data.paths) ? data.paths : [])
    }
  })

  function normalize(input) {
    if (typeof input === 'string') return [{ role: 'user', content: input }]
    if (!Array.isArray(input)) return []
    var out = []
    for (var i = 0; i < input.length; i++) {
      var item = input[i]
      if (typeof item === 'string') { out.push({ role: 'user', content: item }); continue }
      if (!item || typeof item !== 'object') continue
      var content = item.content
      // 数组是内容片段（text / image_url）：原样交给宿主校验与转换，别 String() 成 [object Object]
      if (!Array.isArray(content)) content = String(content == null ? '' : content)
      out.push({ role: item.role || 'user', content: content })
    }
    return out
  }

  function bytesToBase64(bytes) {
    var out = ''
    for (var i = 0; i < bytes.length; i += 0x8000) {
      out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    }
    return btoa(out)
  }

  // 二进制内容（ArrayBuffer / TypedArray / DataView / Blob / File）→ Promise<Uint8Array>；不是就返回 null
  function readBinary(content) {
    try {
      if (typeof ArrayBuffer !== 'undefined') {
        if (content instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(content))
        if (ArrayBuffer.isView(content)) {
          return Promise.resolve(new Uint8Array(content.buffer, content.byteOffset, content.byteLength))
        }
      }
      if (typeof Blob !== 'undefined' && content instanceof Blob) {
        return content.arrayBuffer().then(function (buf) { return new Uint8Array(buf) })
      }
    } catch (e) {}
    return null
  }

  var FS_MIME = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', mp3: 'audio/mpeg', wav: 'audio/wav',
    ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', woff: 'font/woff', woff2: 'font/woff2',
    ttf: 'font/ttf', otf: 'font/otf'
  }

  // 值一律按文本存，但对象要能原样取回来：加 json: 前缀区分，
  // 否则作品传个对象进来，存下去就是 "[object Object]"（真实踩过）。
  function encode(value) {
    if (value === null || value === undefined) return null
    if (typeof value === "object") {
      try { return "json:" + JSON.stringify(value) } catch (e) { return String(value) }
    }
    return String(value)
  }

  function decode(raw) {
    if (raw === null || raw === undefined) return null
    var text = String(raw)
    if (text.slice(0, 5) === "json:") {
      try { return JSON.parse(text.slice(5)) } catch (e) { return text }
    }
    return text
  }

  function localGet(key) {
    try {
      return decode(window.localStorage.getItem('cl:' + key))
    } catch (e) {
      return Object.prototype.hasOwnProperty.call(mem, key) ? decode(mem[key]) : null
    }
  }

  function localSet(key, encoded) {
    try {
      if (encoded === null) window.localStorage.removeItem('cl:' + key)
      else window.localStorage.setItem('cl:' + key, encoded)
    } catch (e) {
      if (encoded === null) delete mem[key]
      else mem[key] = encoded
    }
  }

  window.cl = {
    version: 1,
    /** 是否跑在 Chat Lite 的沙盒里；导出的单文件里是 false */
    hosted: hosted,
    /**
     * 调模型。input 可以是字符串、[{role,content}] 数组；content 也可以是 OpenAI 风格的内容片段数组：
     *   [{ type:'text', text:'这是哪' }, { type:'image_url', image_url:{ url:'data:image/jpeg;base64,...' } }]
     * 图片还接受 https 地址（要用户在作品设置里打开开关，由 App 代下）。
     * 单张 ≤2MB、一次最多 4 张、总量 ≤6MB；超限或格式不对会 reject 带原因的错误。
     * opts: { system, temperature, timeout, onDelta } —— 模型与地址由主窗口定，作品不能选。
     */
    ai: function (input, opts) {
      opts = opts || {}
      if (!hosted) return Promise.reject(new Error('这个作品要在 Chat Lite 的沙盒里打开才能调用 AI'))
      var messages = normalize(input)
      if (messages.length === 0) return Promise.reject(new Error('messages 不能为空'))
      return invoke('${BRIDGE_AI}', { messages: messages, system: opts.system, temperature: opts.temperature },
        opts.timeout || 120000, opts.onDelta)
    },
    store: {
      get: function (key) {
        if (!hosted) return Promise.resolve(localGet(key))
        return invoke('${BRIDGE_KV_GET}', { key: String(key) }, 10000).then(decode)
      },
      set: function (key, value) {
        var encoded = encode(value)
        if (!hosted) { localSet(String(key), encoded); return Promise.resolve(true) }
        return invoke('${BRIDGE_KV_SET}', { key: String(key), value: encoded }, 10000)
      },
      remove: function (key) {
        if (!hosted) { localSet(String(key), null); return Promise.resolve(true) }
        return invoke('${BRIDGE_KV_SET}', { key: String(key), value: null }, 10000)
      }
    },
    /**
     * 往当前作品里存东西（用户能在文件页看到、也能手动删）。
     * 只收数据文件：.html/.css/.js 一律拒绝——作品改自己的代码会让预览重载。
     * content 可以是字符串、对象（自动转 JSON），也可以是 Blob / File / ArrayBuffer / Uint8Array：
     * 二进制只允许写到图片、字体、音视频这类路径（如 img/a.png），按 base64 存进文件表。
     */
    fs: {
      write: function (path, content) {
        if (!hosted) return Promise.reject(new Error('这个作品要在 Chat Lite 的沙盒里打开才能写文件'))
        var binary = readBinary(content)
        if (binary) {
          return binary.then(function (bytes) {
            return invoke('${BRIDGE_FS_WRITE}', { path: String(path), content: bytesToBase64(bytes), encoding: 'base64' }, 15000)
          })
        }
        var text = typeof content === 'string' ? content : JSON.stringify(content)
        return invoke('${BRIDGE_FS_WRITE}', { path: String(path), content: text }, 15000)
      },
      remove: function (path) {
        if (!hosted) return Promise.reject(new Error('这个作品要在 Chat Lite 的沙盒里打开才能删文件'))
        return invoke('${BRIDGE_FS_REMOVE}', { path: String(path) }, 15000)
      },
      read: function (path) {
        if (!hosted) return Promise.resolve(null)
        return invoke('${BRIDGE_FS_READ}', { path: String(path) }, 10000)
      },
      /** 读成可直接塞进 img.src 的 data URL（图片/字体等二进制文件）；文本文件或不存在返回 null */
      readDataUrl: function (path) {
        if (!hosted) return Promise.resolve(null)
        return invoke('${BRIDGE_FS_READ}', { path: String(path) }, 10000).then(function (content) {
          if (content == null) return null
          var text = String(content)
          if (text.slice(0, 5) === 'data:') return text
          var p = String(path)
          var ext = p.indexOf('.') >= 0 ? p.slice(p.lastIndexOf('.') + 1).toLowerCase() : ''
          var mime = FS_MIME[ext]
          if (!mime) return null
          return 'data:' + mime + ';base64,' + text.replace(/\s+/g, '')
        })
      },
      list: function (prefix) {
        if (!hosted) return Promise.resolve([])
        return invoke('${BRIDGE_FS_LIST}', { prefix: String(prefix || '') }, 10000)
      }
    }
  }
})()</script>`

/** 把 SDK 塞进 `<head>` 最前面（要早于作品自己的脚本执行） */
export function withSandboxSdk(html: string): string {
  if (html.includes('window.cl = {')) return html
  const head = /<head\b[^>]*>/i.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + SANDBOX_SDK + html.slice(at)
  }
  const doc = /<html\b[^>]*>/i.exec(html)
  if (doc) {
    const at = doc.index + doc[0].length
    return html.slice(0, at) + SANDBOX_SDK + html.slice(at)
  }
  return SANDBOX_SDK + html
}
