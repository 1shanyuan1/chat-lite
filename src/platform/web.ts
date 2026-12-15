import { readResponseStream, type BinaryResponse, type HttpRequest, type HttpResponse, type Platform } from './types'

export const webPlatform: Platform = {
  kind: 'web',

  async *stream(req: HttpRequest, signal?: AbortSignal) {
    const res = await fetch(req.url, {
      method: req.method ?? 'POST',
      headers: req.headers,
      body: req.body,
      signal,
    })
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      throw new Error(`HTTP ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`)
    }
    if (!res.body) throw new Error('当前环境不支持流式响应')
    yield* readResponseStream(res.body)
  },

  async request(req: HttpRequest): Promise<HttpResponse> {
    const res = await fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers,
      body: req.body,
    })
    return { status: res.status, text: await res.text() }
  },

  async fetchBinary(url: string, maxBytes: number, signal?: AbortSignal): Promise<BinaryResponse> {
    const res = await fetch(url, { method: 'GET', credentials: 'omit', redirect: 'follow', signal })
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    const declared = Number(res.headers.get('content-length') ?? '')
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`文件超过大小上限（${Math.round(maxBytes / 1024)} KB）`)
    }
    if (!res.body) {
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > maxBytes) throw new Error(`文件超过大小上限（${Math.round(maxBytes / 1024)} KB）`)
      return { status: res.status, contentType, bytes }
    }
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.length
        if (total > maxBytes) throw new Error(`文件超过大小上限（${Math.round(maxBytes / 1024)} KB）`)
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    const bytes = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      bytes.set(chunk, at)
      at += chunk.length
    }
    return { status: res.status, contentType, bytes }
  },

  async openLink(url: string) {
    window.open(url, '_blank', 'noopener,noreferrer')
  },

  async exportBinaryFile(filename: string, bytes: Uint8Array, mime = 'application/zip') {
    const blob = new Blob([bytes as BlobPart], { type: mime })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },

  async exportTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },
}
