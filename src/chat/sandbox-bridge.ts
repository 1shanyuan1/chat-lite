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

/** 一次请求最多带几条消息、多长；超了直接拒，别让一个玩具把上下文塞爆 */
export const AI_MAX_MESSAGES = 20
export const AI_MAX_MESSAGE_CHARS = 20_000
export const AI_MAX_TOTAL_CHARS = 60_000
export const AI_MAX_SYSTEM_CHARS = 8_000
export const KV_MAX_KEY = 120
export const KV_MAX_VALUE = 200_000
/** 作品自己写文件的上限：单文件 2MB 字符、整个项目 20MB 字符 */
export const FS_MAX_FILE = 2_000_000
export const FS_MAX_TOTAL = 20_000_000

export interface SandboxAiMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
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
  content: string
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

function asText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  if (value.length > max) return null
  return value
}

/**
 * 解析一条来自 iframe 的消息。形状不对、超限、类型不认识一律返回 null（静默丢弃），
 * 这样沙盒里贴错代码不会把主窗口搞出莫名其妙的行为。
 */
export function parseSandboxCommand(data: unknown): SandboxCommand | null {
  if (!data || typeof data !== 'object') return null
  const raw = data as Record<string, unknown>
  const reqId = asText(raw.reqId, 64)
  if (!reqId) return null

  if (raw.__cl === BRIDGE_AI) {
    if (!Array.isArray(raw.messages) || raw.messages.length === 0) return null
    if (raw.messages.length > AI_MAX_MESSAGES) return null
    const messages: SandboxAiMessage[] = []
    let total = 0
    for (const item of raw.messages) {
      if (!item || typeof item !== 'object') return null
      const row = item as Record<string, unknown>
      const content = asText(row.content, AI_MAX_MESSAGE_CHARS)
      if (content == null) return null
      const role = row.role === 'assistant' || row.role === 'system' ? row.role : 'user'
      total += content.length
      messages.push({ role, content })
    }
    if (total > AI_MAX_TOTAL_CHARS) return null
    const systemText = raw.system == null ? null : asText(raw.system, AI_MAX_SYSTEM_CHARS)
    if (raw.system != null && systemText == null) return null
    const system = systemText ?? undefined
    const temperature =
      typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
        ? Math.min(2, Math.max(0, raw.temperature))
        : undefined
    return { kind: 'ai', reqId, messages, system, temperature }
  }

  if (raw.__cl === BRIDGE_KV_GET) {
    const key = asText(raw.key, KV_MAX_KEY)
    return key ? { kind: 'kv-get', reqId, key } : null
  }

  if (raw.__cl === BRIDGE_KV_SET) {
    const key = asText(raw.key, KV_MAX_KEY)
    if (!key) return null
    if (raw.value === null) return { kind: 'kv-set', reqId, key, value: null }
    const value = asText(raw.value, KV_MAX_VALUE)
    return value == null ? null : { kind: 'kv-set', reqId, key, value }
  }

  if (raw.__cl === BRIDGE_FS_WRITE) {
    const path = asText(raw.path, 200)
    const content = asText(raw.content, FS_MAX_FILE)
    if (!path || content == null) return null
    // 作品不能改自己的代码：改了会让预览重载，还可能自己把自己写坏
    if (/\.(html?|css|js|mjs)$/i.test(path)) return null
    return { kind: 'fs-write', reqId, path, content }
  }

  if (raw.__cl === BRIDGE_FS_REMOVE) {
    const path = asText(raw.path, 200)
    return path ? { kind: 'fs-remove', reqId, path } : null
  }

  if (raw.__cl === BRIDGE_FS_READ) {
    const path = asText(raw.path, 200)
    return path ? { kind: 'fs-read', reqId, path } : null
  }

  if (raw.__cl === BRIDGE_FS_LIST) {
    const prefix = raw.prefix == null ? '' : asText(raw.prefix, 200)
    return prefix == null ? null : { kind: 'fs-list', reqId, prefix }
  }

  return null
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
      out.push({ role: item.role || 'user', content: String(item.content == null ? '' : item.content) })
    }
    return out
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
     * 调模型。input 可以是字符串、[{role,content}] 数组。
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
     */
    fs: {
      write: function (path, content) {
        if (!hosted) return Promise.reject(new Error('这个作品要在 Chat Lite 的沙盒里打开才能写文件'))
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
