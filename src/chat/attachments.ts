/**
 * 附件：图片走多模态，其余文件抽成文本拼进消息正文。
 * 参考 Chatbox 社区版的做法——图片先压到能接受的大小再发，文本文件当上下文注入，
 * 而不是把整份文件塞进 system prompt（那样会把每一轮都撑爆）。
 * 文本抽取按内容魔数判型（图片 / PDF / zip 家族），逻辑在 extract.ts；
 * PDF 走 pdfjs（pdf.ts），docx / xlsx / pptx / zip 在 extract.ts 里用正则扫 XML。
 */

import {
  decodeTextLike,
  extractZipText,
  isKnownBinary,
  isTextFile,
  looksLikeHeic,
  looksLikeImage,
  MAX_ZIP_BYTES,
  oleText,
  rtfText,
  sniffDocKind,
  sniffImageMime,
} from '@/chat/extract'
import { bytesToDataUrl } from '@/chat/bundle'

export type AttachmentKind = 'image' | 'text'

export interface Attachment {
  id: string
  kind: AttachmentKind
  name: string
  mime: string
  /** 原始字节数，仅用于显示 */
  size: number
  /** 文本文件内容（超出上限时截断） */
  text?: string
  /** 图片的 data URL（可能已压缩） */
  dataUrl?: string
  /** 辅助识图模型给出的文字描述；有值就不再发原图 */
  description?: string
  /** 文本被截断过 */
  truncated?: boolean
}

/** 单条消息最多带几张图：再多既贵又容易触发网关限制 */
export const MAX_IMAGES = 9
/** 图片保留轮数默认值：含本轮在内，最近 2 轮的请求带原图 */
export const IMAGE_RESEND_TURNS = 2
/** 文本附件最多注入多少字符，超出截断（约 10 万汉字） */
export const MAX_TEXT_CHARS = 200_000
/** 图片长边上限，超过就等比缩小 */
export const MAX_IMAGE_DIM = 1536
/** 小于这个体积且不用缩放的图直接原样带走，避免二次压缩 */
const KEEP_ORIGINAL_BYTES = 400 * 1024

const textDecoder = new TextDecoder('utf-8')

export const isImageFile = (file: File) => file.type.startsWith('image/')

/**
 * 文件选择器的类型白名单。
 * 图片扩展名要一个个写出来：部分安卓文件管理器只认扩展名，只给 `image/*`
 * 会把 png / jpg 灰掉，用户看到的就是「不支持 png」。
 * 末尾的 text/* 兜住没列到的文本类文件（.lrc / .tex / .bat …），
 * 真正的判定在 readAttachment 里按内容做，这里只负责别把文件挡在选择器外。
 */
export const ATTACH_ACCEPT = [
  'image/*',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf', '.odt', '.ods', '.odp', '.epub',
  '.zip', '.txt', '.md', '.markdown', '.json', '.jsonl', '.csv', '.tsv', '.yaml', '.yml', '.xml',
  '.html', '.htm', '.css', '.js', '.jsx', '.ts', '.tsx', '.vue', '.py', '.java', '.kt', '.go', '.rs',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.rb', '.swift', '.lua', '.sh', '.bash', '.sql', '.log',
  '.ini', '.toml', '.conf', '.env', '.properties', '.gradle',
  'text/*',
].join(',')

/**
 * 解码一张图。优先 createImageBitmap（快、直接吃 File），
 * 老 WebView 没有就退回 <img> + objectURL。
 */
interface DecodedImage {
  width: number
  height: number
  source: CanvasImageSource
  dispose?: () => void
}

async function decodeImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    return { width: bitmap.width, height: bitmap.height, source: bitmap, dispose: () => bitmap.close() }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('图片解码失败'))
      el.src = url
    })
    return { width: img.naturalWidth, height: img.naturalHeight, source: img, dispose: () => URL.revokeObjectURL(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/**
 * 缩到长边 MAX_IMAGE_DIM 以内再转 JPEG。
 * 先铺白底：PNG 的透明区域转 JPEG 会变黑。
 *
 * 解不开的图不再判死（长截图、少见的编码、老 WebView 的解码器都可能失败）：
 * 原样把字节带走，模型端多半能解——总比「这个格式不支持」直接拒收好。
 * strict 用于 HEIC 这类「发出去也白搭」的格式，让调用方拿到失败再给明确提示。
 */
async function compressImage(file: File, bytes: Uint8Array, strict = false): Promise<string> {
  // 兜底路径不经过 FileReader：安卓某些 provider 给的 File 读不动，字节我们本来就有
  const original = () => bytesToDataUrl(bytes, sniffImageMime(bytes) ?? 'image/jpeg')
  let decoded: DecodedImage
  try {
    decoded = await decodeImage(file)
  } catch (error) {
    if (strict) throw error
    return original()
  }
  try {
    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(decoded.width, decoded.height))
    if (scale === 1 && file.size <= KEEP_ORIGINAL_BYTES) return original()

    const width = Math.max(1, Math.round(decoded.width * scale))
    const height = Math.max(1, Math.round(decoded.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return original()
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(decoded.source, 0, 0, width, height)
    // 0.9：截图里的正文小字比 0.82 清楚一截，体积代价不大
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
    // 画布过大时 toDataURL 会返回 "data:," —— 这种空图发出去只会换来一个 400
    return dataUrl.length > 64 ? dataUrl : original()
  } catch {
    if (strict) throw new Error('图片编码失败')
    return original()
  } finally {
    decoded.dispose?.()
  }
}

/** 读一个文件成附件；不支持的类型直接抛错，由调用方提示 */
export async function readAttachment(file: File): Promise<Attachment> {
  const base = {
    id: crypto.randomUUID(),
    name: file.name || '未命名文件',
    size: file.size,
    mime: file.type || 'application/octet-stream',
  }
  const bytes = new Uint8Array(await file.arrayBuffer())

  if (looksLikeImage(bytes)) {
    const dataUrl = await compressImage(file, bytes)
    // mime 按魔数定：安卓上 File.type 常常是空的或被填成 octet-stream，
    // 照抄会把「图片」发成「未知文件」，网关直接判成不支持
    const mime = sniffImageMime(bytes) ?? 'image/jpeg'
    return { ...base, kind: 'image', mime, dataUrl }
  }

  if (looksLikeHeic(bytes)) {
    // 先试一次：个别 WebView 认识 HEIF，解得了就照常发
    try {
      const dataUrl = await compressImage(file, bytes, true)
      return { ...base, kind: 'image', mime: 'image/heic', dataUrl }
    } catch {
      throw new Error(`${file.name} 是 HEIC / HEIF 照片，网页内核解不开。先在相册里导出成 JPEG 或 PNG 再发`)
    }
  }

  const asText = (raw: string): Attachment => ({
    ...base,
    kind: 'text',
    text: raw.length > MAX_TEXT_CHARS ? raw.slice(0, MAX_TEXT_CHARS) : raw,
    truncated: raw.length > MAX_TEXT_CHARS,
  })

  // PDF / Office / 压缩包：按内容魔数判型后抽文本。pdfjs 很大，动态加载——
  // 不传 PDF 就不下载主模块与 worker
  const kind = sniffDocKind(file, bytes)
  if (kind === 'pdf') {
    const { text } = await (await import('@/chat/pdf')).extractPdfText(bytes)
    if (!text.trim()) {
      throw new Error(`${file.name} 没有可提取的文字——可能是扫描件（整页都是图），需要先转成带文字层的 PDF`)
    }
    return asText(text)
  }
  if (kind === 'zip') {
    if (bytes.length > MAX_ZIP_BYTES) throw new Error(`${file.name} 太大——压缩包上限 100 MB`)
    return asText(await extractZipText(bytes))
  }
  if (kind === 'rtf') {
    const text = rtfText(bytes)
    if (!text.trim()) throw new Error(`${file.name} 里没有可读的文字`)
    return asText(text)
  }
  if (kind === 'ole') {
    try {
      return asText(oleText(bytes))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`${file.name}：${reason}——要完整内容请另存为 .docx / .xlsx / .pptx 再发`)
    }
  }

  if (isTextFile(file.name, file.type)) {
    return asText(decodeTextLike(bytes) ?? textDecoder.decode(bytes))
  }

  // 扩展名不在白名单也不等于不能读：按内容再判一次（.lrc / .tex / .bat / 无后缀配置…）
  if (!isKnownBinary(file.name)) {
    const sniffed = decodeTextLike(bytes)
    if (sniffed !== null) return asText(sniffed)
  }

  throw new Error(
    `${file.name} 暂不支持。能带的文件：图片（png / jpg / webp / gif / bmp / avif）、PDF、Word / Excel / PPT（新旧格式都行）、RTF、OpenDocument、EPUB、压缩包（zip），以及任何文本类文件（txt / md / json / csv / 代码…）`
  )
}

/** data URL 拆成 base64，协议里要的是裸数据 */
export const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(',') + 1)

/** 图片附件 → 协议用的裸数据；已经有文字描述的就不再发原图 */
export function wireImages(attachments?: Attachment[]): Array<{ mime: string; data: string }> | undefined {
  const images = (attachments ?? []).filter((a) => a.kind === 'image' && a.dataUrl && !a.description)
  if (images.length === 0) return undefined
  return images.map((a) => ({ mime: a.mime || 'image/jpeg', data: base64Of(a.dataUrl!) }))
}

/**
 * 超出图片保留窗口的历史轮次：原图撤下，换成一行占位说明。
 * 模型仍然知道「这一轮配了张图」，只是看不见原图——比静默丢掉好，
 * 也比每轮重发便宜一个数量级（长对话里图片重发是成本增长最快的一项）。
 * 有识图描述的图片本来就是文字，不受窗口影响。
 */
export function expireImages(attachments: Attachment[] | undefined, windowTurns: number): Attachment[] | undefined {
  const raw = attachments?.filter((a) => a.kind === 'image' && a.dataUrl && !a.description)
  if (!raw?.length) return attachments
  return attachments!.map((a) =>
    a.kind === 'image' && a.dataUrl && !a.description
      ? { ...a, kind: 'text' as const, text: `（原图已省略——请求只带最近 ${windowTurns} 轮的图片）`, dataUrl: undefined }
      : a
  )
}

/**
 * 用户正文 + 附件。
 * 图片若有识图描述就换成文字，文本文件直接拼内容。
 */
export function userText(content: string, attachments?: Attachment[]): string {
  const images = (attachments ?? [])
    .filter((a) => a.kind === 'image' && a.description?.trim())
    .map((a) => `【图片：${a.name}】\n${a.description!.trim()}`)
  const files = (attachments ?? [])
    .filter((a) => a.kind === 'text' && a.text?.trim())
    .map((a) => `【文件：${a.name}】\n${a.text!.trim()}`)
  return [content.trim(), ...images, ...files].filter(Boolean).join('\n\n')
}

export const hasContent = (content: string, attachments?: Attachment[]) =>
  Boolean(content.trim()) || Boolean(attachments?.length)

export const formatSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
