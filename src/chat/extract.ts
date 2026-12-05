/**
 * 二进制文档 → 纯文本：PDF（走 pdfjs，见 pdf.ts）、docx / xlsx / pptx（zip + XML）、
 * 普通压缩包（把里面能转文本的文件都提出来）。与角色卡导入同一思路：类型按内容魔数
 * 识别，扩展名只做参考。Office 三件套本质都是 zip，认出包里的关键 XML 就能抽文本——
 * 不引 mammoth / SheetJS 这类大依赖，常见文档的文本抽取靠正则扫 XML 就够。
 */
import { unzipSync } from 'fflate'
import { findZipOffset, type BundleEntry } from '@/chat/bundle'

const textDecoder = new TextDecoder('utf-8')

/** 单个压缩包的体积上限：再大解压时 WebView 内存撑不住 */
export const MAX_ZIP_BYTES = 100 * 1024 * 1024
/** 解压护栏：单条解压后超过 20MB、或全包解压总量超过 64MB 的条目不解——
 *  zip 是放大器（压缩比可以很高），Android WebView 的堆有限，OOM 会整页闪退 */
const MAX_UNZIPPED_BYTES = 64 * 1024 * 1024

export const extensionOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')

/* ---------------- 类型识别（按内容） ---------------- */

/** 浏览器能解的图：PNG / JPEG / GIF / BMP / WEBP / AVIF。HEIC 解不了，不认 */
export function looksLikeImage(b: Uint8Array): boolean {
  if (b.length < 12) return false
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true // PNG
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true // JPEG
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return true // GIF8
  if (b[0] === 0x42 && b[1] === 0x4d) return true // BM（BMP）
  if (String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return true
  if (String.fromCharCode(b[4], b[5], b[6], b[7]) === 'ftyp') {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11])
    return brand === 'avif' || brand === 'avis'
  }
  return false
}

/**
 * 图片的真实 MIME。
 * 安卓上从文件管理器拿到的 File 常常没有 type（甚至给成 octet-stream），
 * 直接拿 file.type 当 mime 发出去，网关会判成「不是图片」——所以按魔数定。
 */
export function sniffImageMime(b: Uint8Array): string | null {
  if (b.length < 12) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp'
  if (String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return 'image/webp'
  if (String.fromCharCode(b[4], b[5], b[6], b[7]) === 'ftyp') {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11])
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  return null
}

/** HEIC / HEIF：iPhone 与部分安卓的默认拍照格式，WebView 解不了，单独认出来给明确提示 */
export function looksLikeHeic(b: Uint8Array): boolean {
  if (b.length < 12) return false
  if (String.fromCharCode(b[4], b[5], b[6], b[7]) !== 'ftyp') return false
  const brand = String.fromCharCode(b[8], b[9], b[10], b[11])
  return ['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'].includes(brand)
}

/** %PDF- */
export const looksLikePdf = (b: Uint8Array) =>
  b.length >= 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46

/** {\rtf（前面可能有 BOM 或空白） */
export function looksLikeRtf(b: Uint8Array): boolean {
  let i = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x0a || b[i] === 0x0d || b[i] === 0x09)) i += 1
  return b[i] === 0x7b && b[i + 1] === 0x5c && b[i + 2] === 0x72 && b[i + 3] === 0x74 && b[i + 4] === 0x66
}

/** OLE 复合文档：旧版 .doc / .xls / .ppt 都是它 */
export function looksLikeOle(b: Uint8Array): boolean {
  const magic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
  return b.length >= 8 && magic.every((v, i) => b[i] === v)
}

export type DocKind = 'pdf' | 'zip' | 'rtf' | 'ole'

/**
 * 能不能当「文档」解析。图片不在这里（走多模态），认不出来返回 null。
 * 纯文本类不做 zip 深扫——正文里凑巧出现 PK 字节不该改变判定；
 * 所以顺序是：图片魔数 → PDF / RTF / OLE 魔数 → 文本扩展名 → zip 深扫 → 扩展名兜底。
 */
export function sniffDocKind(file: { name: string; type?: string }, b: Uint8Array): DocKind | null {
  if (looksLikeImage(b)) return null
  if (looksLikePdf(b)) return 'pdf'
  if (isTextFile(file.name, file.type)) return null
  if (looksLikeRtf(b)) return 'rtf'
  if (looksLikeOle(b)) return 'ole'
  if (findZipOffset(b) >= 0) return 'zip'
  // 魔数被前缀破坏的极端情况，靠扩展名兜底
  const ext = extensionOf(file.name)
  if (ext === 'pdf') return 'pdf'
  if (ext === 'rtf') return 'rtf'
  if (ext === 'doc' || ext === 'xls' || ext === 'ppt') {
    // 不少系统把 HTML 表格直接存成 .xls：能当文本读就别按二进制去扫
    return decodeTextLike(b) !== null ? null : 'ole'
  }
  if (['docx', 'xlsx', 'pptx', 'zip', 'charx', 'epub', 'odt', 'ods', 'odp'].includes(ext)) return 'zip'
  return null
}

/* ---------------- 文本类判定（从 attachments 挪过来，extract 是文件类型的知识中心） ---------------- */

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'yaml', 'yml', 'xml', 'html', 'htm', 'xhtml',
  'css', 'js', 'jsx', 'ts', 'tsx', 'vue', 'svelte', 'py', 'java', 'kt', 'go', 'rs', 'c', 'h',
  'cpp', 'hpp', 'cs', 'php', 'rb', 'swift', 'lua', 'r', 'sh', 'bash', 'zsh', 'sql', 'log',
  'ini', 'toml', 'conf', 'env', 'gitignore', 'properties', 'gradle', 'svg', 'srt', 'vtt',
])

const TEXT_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-yaml',
  'application/x-sh',
])

export function isTextFile(name: string, mime = ''): boolean {
  if (mime.startsWith('text/')) return true
  if (TEXT_MIMES.has(mime)) return true
  return TEXT_EXTENSIONS.has(extensionOf(name))
}

/**
 * 这些扩展名一定是二进制，不做「按内容当文本」的兜底——
 * 否则一个开头刚好是可读字符的 exe / 视频，会被当成文本塞进提示词。
 */
const BINARY_EXTENSIONS = new Set([
  'exe', 'dll', 'so', 'dylib', 'msi', 'apk', 'ipa', 'aab', 'jar', 'war', 'class', 'bin', 'dat',
  'db', 'sqlite', 'sqlite3', 'mdb', 'mp4', 'm4v', 'mov', 'avi', 'mkv', 'webm', 'flv', 'wmv',
  'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'opus', 'ttf', 'otf', 'woff', 'woff2', 'eot',
  'psd', 'ai', 'sketch', 'fig', 'blend', 'obj', 'fbx', 'glb', 'gltf', '7z', 'rar', 'gz', 'tar',
  'bz2', 'xz', 'zst', 'iso', 'dmg', 'pkg', 'deb', 'rpm', 'wasm', 'lnk', 'torrent',
])

export const isKnownBinary = (name: string) => BINARY_EXTENSIONS.has(extensionOf(name))

/* ---------------- 文本兜底：不看扩展名，按内容判断 ---------------- */

const utf8Strict = new TextDecoder('utf-8', { fatal: true })
/** 老环境（没编进完整 ICU）没有 gbk，构造时就会抛，兜住即可 */
const gbkDecoder = (() => {
  try {
    return new TextDecoder('gbk')
  } catch {
    return null
  }
})()

/**
 * 「这个文件能不能当文本读」的内容判据。
 * 扩展名白名单永远会漏（.lrc / .tex / .bat / .ps1 / 没后缀的配置文件…），
 * 所以最后再按字节判一次：没有 NUL、控制字符不多、能按 UTF-8 或 GBK 解开，就当文本。
 * 认不出来返回 null，交给调用方报错。
 */
export function decodeTextLike(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192))
  let controls = 0
  for (let i = 0; i < sample.length; i += 1) {
    const b = sample[i]
    // NUL 基本可以断定是二进制（UTF-16 的文本也当二进制，附件里极少见）
    if (b === 0) return null
    if (b < 0x09 || (b > 0x0d && b < 0x20)) controls += 1
  }
  if (controls > sample.length * 0.02) return null

  try {
    return utf8Strict.decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    /* 不是 UTF-8，试 GBK */
  }
  if (!gbkDecoder) return null
  const text = gbkDecoder.decode(bytes)
  const bad = (text.match(/\uFFFD/g) ?? []).length
  // 解错了会满屏替换符；留一点点余量给夹在中间的个别坏字节
  return bad <= Math.max(2, Math.round(text.length * 0.002)) ? text.replace(/^\uFEFF/, '') : null
}

/* ---------------- RTF：控制字 + 代码页字节串 ---------------- */

/** RTF 的 \'hh 是「文档代码页」里的一个字节，\ansicpgN 声明是哪一页 */
function rtfEncoding(code: number): string {
  if (code === 936 || code === 54936) return 'gbk'
  if (code === 65001) return 'utf-8'
  if (code === 950) return 'big5'
  if (code === 932) return 'shift_jis'
  if (code === 949) return 'euc-kr'
  return 'windows-1252'
}

/** 这些目标组里全是排版元数据，正文不在里面 */
const RTF_SKIP_DEST = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'objclass',
  'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'footnote', 'annotation',
  'fldinst', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'themedata',
  'colorschememapping', 'datastore', 'latentstyles', 'xmlnstbl', 'filetbl', 'revtbl', 'pnseclvl',
])

/**
 * RTF → 纯文本。只留正文：丢格式控制字、跳过字体表/图片等目标组，
 * \par / \line / \row 变换行，\tab / \cell 变制表，\'hh 按代码页还原（中文文档多是 936）。
 */
export function rtfText(bytes: Uint8Array): string {
  const raw = new TextDecoder('latin1').decode(bytes)
  const parts: Array<string | number> = []
  const stack: boolean[] = []
  let skip = false
  let ucSkip = 1
  let ucLeft = 0
  let encoding = 'windows-1252'
  let i = 0

  /** fallback=true 的是 \uN 后面跟的替代字符，按 \uc 的数量丢掉 */
  const emit = (value: string | number, fallback = true) => {
    if (skip) return
    if (fallback && ucLeft > 0) {
      ucLeft -= 1
      return
    }
    parts.push(value)
  }

  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '{') {
      stack.push(skip)
      i += 1
      continue
    }
    if (ch === '}') {
      skip = stack.pop() ?? false
      i += 1
      continue
    }
    // RTF 源码里的换行不是内容，换行全靠 \par
    if (ch === '\r' || ch === '\n') {
      i += 1
      continue
    }
    if (ch !== '\\') {
      emit(ch)
      i += 1
      continue
    }

    const next = raw[i + 1]
    if (next === undefined) break
    if (next === '\\' || next === '{' || next === '}') {
      emit(next)
      i += 2
      continue
    }
    if (next === "'") {
      const byte = parseInt(raw.slice(i + 2, i + 4), 16)
      if (Number.isFinite(byte)) {
        emit(byte)
        i += 4
      } else {
        i += 2
      }
      continue
    }
    if (next === '~') {
      emit(' ')
      i += 2
      continue
    }
    if (next === '_') {
      emit('-')
      i += 2
      continue
    }
    if (next === '*') {
      // 可忽略目标：整组跳过，\*} 的组结束时恢复
      skip = true
      i += 2
      continue
    }
    if (!/[a-zA-Z]/.test(next)) {
      i += 2
      continue
    }

    let j = i + 1
    let word = ''
    while (j < raw.length && /[a-zA-Z]/.test(raw[j])) {
      word += raw[j]
      j += 1
    }
    let sign = 1
    if (raw[j] === '-') {
      sign = -1
      j += 1
    }
    let digits = ''
    while (j < raw.length && raw[j] >= '0' && raw[j] <= '9') {
      digits += raw[j]
      j += 1
    }
    if (raw[j] === ' ') j += 1
    const value = digits ? sign * Number(digits) : undefined
    i = j

    if (word === 'par' || word === 'line' || word === 'row' || word === 'sect' || word === 'page') {
      emit('\n')
      continue
    }
    if (word === 'tab' || word === 'cell') {
      emit('\t')
      continue
    }
    if (word === 'uc') {
      ucSkip = value ?? 1
      continue
    }
    if (word === 'u') {
      if (value !== undefined) emit(String.fromCharCode(value < 0 ? value + 65536 : value), false)
      ucLeft = ucSkip
      continue
    }
    if (word === 'ansicpg' && value !== undefined) {
      encoding = rtfEncoding(value)
      continue
    }
    if (RTF_SKIP_DEST.has(word)) {
      skip = true
      continue
    }
    // 其余控制字都是格式（\b \i \fs20 \pard …），丢掉
  }

  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(encoding)
  } catch {
    decoder = new TextDecoder('windows-1252')
  }
  let out = ''
  let pending: number[] = []
  const flush = () => {
    if (pending.length === 0) return
    out += decoder.decode(new Uint8Array(pending))
    pending = []
  }
  for (const part of parts) {
    if (typeof part === 'number') pending.push(part)
    else {
      flush()
      out += part
    }
  }
  flush()
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/* ---------------- OpenDocument（odt / ods / odp） ---------------- */

const isOdf = (entries: BundleEntry[]): boolean => {
  const mime = entries.find((e) => e.path === 'mimetype')
  if (!mime) return false
  return textDecoder.decode(mime.bytes).trim().startsWith('application/vnd.oasis.opendocument')
}

/** content.xml 里段落 / 标题 / 表格都在标签里，剥掉标签就是正文 */
export function odfText(entries: BundleEntry[]): string {
  const entry = entries.find((e) => e.path === 'content.xml') ?? entries.find((e) => e.path.endsWith('/content.xml'))
  if (!entry) throw new Error('不是 OpenDocument 文件（zip 里没有 content.xml）')
  const xml = textDecoder
    .decode(entry.bytes)
    .replace(/<text:s\b[^>]*\/>/g, (tag) => ' '.repeat(Math.max(1, Number(attrOf(tag, 'text:c') ?? 1) || 1)))
    .replace(/<text:tab\b[^>]*\/>/g, '\t')
    .replace(/<text:line-break\b[^>]*\/>/g, '\n')
    .replace(/<\/text:(?:p|h)>/g, '\n')
    .replace(/<\/table:table-cell>/g, '\t')
    .replace(/<\/table:table-row>/g, '\n')
    .replace(/<[^>]*>/g, '')
  return decodeEntities(xml)
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line) => line.trim())
    .join('\n')
}

/* ---------------- 旧版 Office（.doc / .xls / .ppt）：OLE 复合文档 ---------------- */

/** 单条可读串的最短长度：短于此的基本都是二进制里凑出来的噪声 */
const OLE_MIN_RUN = 4
/** 旧版 Office 的提取上限：本来就是粗提，给太多只会挤占上下文 */
const OLE_MAX_CHARS = 60_000

/**
 * OLE 复合文档没有轻量解析器（要解 FAT / 目录 / 流），这里做「尽力提取」：
 * 扫文件里的 UTF-16LE 可读串与 GBK / ASCII 可读串，按出现顺序拼回正文。
 * 拿到的是文字，不是版式——表格会散成行、图片丢失，所以返回时明确标注。
 */
export function oleText(bytes: Uint8Array): string {
  const lines: string[] = []
  const seen = new Set<string>()
  const push = (text: string) => {
    const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim()
    if (clean.length < OLE_MIN_RUN || seen.has(clean)) return
    seen.add(clean)
    lines.push(clean)
  }

  // 宽字符正文：Word / Excel 的文本基本都以 UTF-16LE 存
  let wide: string[] = []
  const flushWide = () => {
    if (wide.length >= OLE_MIN_RUN) push(wide.join(''))
    wide = []
  }
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8)
    const printable =
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x09
    if (printable) {
      wide.push(code === 0x0a || code === 0x0d ? '\n' : code === 0x09 ? '\t' : String.fromCharCode(code))
    } else {
      flushWide()
    }
  }
  flushWide()

  // 单字节正文：老文档常用本地代码页（中文是 GBK），按「ASCII + 合法双字节」成串
  const isLead = (b: number) => b >= 0x81 && b <= 0xfe
  const isTrail = (b: number) => b >= 0x40 && b <= 0xfe && b !== 0x7f
  const single = gbkDecoder ?? new TextDecoder('windows-1252')
  let start = -1
  const flushRun = (end: number) => {
    if (start < 0) return
    const slice = bytes.subarray(start, end)
    start = -1
    if (slice.length < 8) return
    let text = ''
    try {
      text = single.decode(slice)
    } catch {
      return
    }
    // 二进制里凑出来的串符号比例很高，要求一半以上是字母 / 汉字 / 数字
    const letters = (text.match(/[\p{L}\p{N}]/gu) ?? []).length
    if (letters < slice.length * 0.5) return
    push(text)
  }
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]
    if (b >= 0x20 && b <= 0x7e) {
      if (start < 0) start = i
      continue
    }
    if ((b === 0x0a || b === 0x0d || b === 0x09) && start >= 0) continue
    if (isLead(b) && isTrail(bytes[i + 1] ?? 0)) {
      if (start < 0) start = i
      i += 1
      continue
    }
    flushRun(i)
  }
  flushRun(bytes.length)

  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // 太短基本等于没扫到（一张表头、一个标题）：与其把噪声当正文，不如直接说读不出来
  if (text.length < 8) throw new Error('旧版 Office 文件里没扫出可读文本')
  return `（旧版 Office 二进制格式，按文本粗略提取：版式、表格结构与图片都会丢失）\n${text.slice(0, OLE_MAX_CHARS)}`
}

/* ---------------- XML 小工具 ---------------- */

/** 只解文档 XML 里实际会出现的实体；&amp; 放最后，避免二次解码 */
const decodeEntities = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')

/** 从一个开标签字符串里取属性值。XML 属性里的引号必转义，所以直接找 "..." 是安全的 */
const attrOf = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i').exec(tag)
  return m?.[1]
}

/* ---------------- docx：段落 = <w:p>，文本 = <w:t>，tab / 换行是独立标签 ---------------- */

export function docxText(entries: BundleEntry[]): string {
  const doc = entries.find((e) => e.path === 'word/document.xml') ?? entries.find((e) => e.path.endsWith('word/document.xml'))
  if (!doc) throw new Error('不是 Word 文档（zip 里没有 word/document.xml）')
  const xml = textDecoder.decode(doc.bytes)
  const paras: string[] = []
  for (const para of xml.matchAll(/<w:p(?:\s[^>]*)?\/>|<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)) {
    let line = ''
    for (const token of (para[1] ?? '').matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:tab|br|cr)\s*\/>/g)) {
      if (token[1] !== undefined) line += token[1]
      else line += token[0].startsWith('<w:tab') ? '\t' : '\n'
    }
    const text = decodeEntities(line).replace(/\s+$/, '')
    if (text.trim()) paras.push(text)
  }
  return paras.join('\n')
}

/* ---------------- xlsx：共享字符串 + 行列对齐 + 日期格式还原 ---------------- */

// 内建日期格式的 numFmtId（0x0E-0x16、0x1B-0x24、0x2D-0x2F、0x32-0x3A）
const DATE_BUILTIN = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58])

/** 自定义格式像不像日期：剥掉 [locale] / "字面量" 之后看有没有 y/d（或 h+s 配 m） */
const looksDateFmt = (code: string) => {
  const cleaned = code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, '').replace(/\\./g, '').toLowerCase()
  return /[dy]/.test(cleaned) || (/[hs]/.test(cleaned) && /m/.test(cleaned))
}

/** Excel 序列号（1900 起算，epoch 差 25569 天）→ 文本。用 UTC 取值避开时区偏移 */
const excelSerialToText = (serial: number): string => {
  const d = new Date(Math.round((serial - 25569) * 86_400_000))
  const p = (n: number) => String(n).padStart(2, '0')
  const day = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
  if (serial < 1) return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
  const frac = serial % 1
  return frac >= 1 / 172_800 ? `${day} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` : day
}

const collectT = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>|<${tag}\\s*/>`, 'g'))].map((m) => m[1] ?? '').join('')

function xlsxSharedStrings(entries: BundleEntry[]): string[] {
  const entry = entries.find((e) => e.path === 'xl/sharedStrings.xml') ?? entries.find((e) => e.path.endsWith('xl/sharedStrings.xml'))
  if (!entry) return []
  const xml = textDecoder.decode(entry.bytes)
  // <si> 里可能是富文本多段 <r><t>，全部串起来
  return [...xml.matchAll(/<si\b[^>]*(?:\/>|>([\s\S]*?)<\/si>)/g)].map((si) => collectT(si[1] ?? '', 't'))
}

/** 单元格样式下标 → 是不是日期格式 */
function xlsxDateStyles(entries: BundleEntry[]): Set<number> {
  const dateStyles = new Set<number>()
  const styles = entries.find((e) => e.path === 'xl/styles.xml') ?? entries.find((e) => e.path.endsWith('xl/styles.xml'))
  if (!styles) return dateStyles
  const xml = textDecoder.decode(styles.bytes)
  const customFmt = new Map<number, string>()
  for (const fmt of xml.matchAll(/<numFmt\b([^>]*?)\/?>/g)) {
    const id = Number(attrOf(fmt[1], 'numFmtId'))
    const code = attrOf(fmt[1], 'formatCode')
    if (Number.isFinite(id) && code) customFmt.set(id, code)
  }
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? ''
  let idx = 0
  for (const xf of xfs.matchAll(/<xf\b([^>]*?)\/?>/g)) {
    const id = Number(attrOf(xf[1], 'numFmtId'))
    const custom = customFmt.get(id)
    if (DATE_BUILTIN.has(id) || (custom !== undefined && looksDateFmt(custom))) dateStyles.add(idx)
    idx += 1
  }
  return dateStyles
}

function xlsxSheetText(xml: string, shared: string[], dateStyles: Set<number>): string {
  const rows: string[] = []
  for (const row of xml.matchAll(/<row\b[^>]*(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: string[] = []
    let cursor = 0
    for (const cell of (row[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1]
      const ref = attrOf(attrs, 'r') ?? ''
      const letters = /^[A-Za-z]+/.exec(ref)?.[0]
      // 列号从引用（如 B3）算；没有引用就按出现顺序排
      const col = letters ? letters.toUpperCase().split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0) - 1 : cursor
      cursor = col + 1
      const body = cell[2] ?? ''
      const t = attrOf(attrs, 't')
      let text = ''
      if (t === 'inlineStr') {
        text = collectT(body, 't')
      } else {
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1]
        if (v !== undefined) {
          if (t === 's') text = shared[Number(v)] ?? ''
          else if (t === 'b') text = v.trim() === '1' ? 'TRUE' : 'FALSE'
          else if (t === 'e') text = '' // 公式错误值不给模型看
          else {
            text = v
            if (dateStyles.has(Number(attrOf(attrs, 's') ?? '-1'))) {
              const serial = Number(v)
              if (Number.isFinite(serial) && serial > 0) text = excelSerialToText(serial)
            }
          }
        }
      }
      cells[col] = decodeEntities(text)
    }
    const line = cells.map((c) => (c ?? '').trimEnd()).join('\t').replace(/\s+$/, '')
    if (line.trim()) rows.push(line)
  }
  return rows.join('\n')
}

export function xlsxText(entries: BundleEntry[]): string {
  const wb = entries.find((e) => e.path === 'xl/workbook.xml') ?? entries.find((e) => e.path.endsWith('xl/workbook.xml'))
  if (!wb) throw new Error('不是 Excel 工作簿（zip 里没有 xl/workbook.xml）')
  const rels = entries.find((e) => e.path === 'xl/_rels/workbook.xml.rels') ?? entries.find((e) => e.path.endsWith('workbook.xml.rels'))
  const relTarget = new Map<string, string>()
  if (rels) {
    for (const rel of textDecoder.decode(rels.bytes).matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
      const id = attrOf(rel[1], 'Id')
      const target = attrOf(rel[1], 'Target')
      if (id && target && attrOf(rel[1], 'TargetMode')?.toLowerCase() !== 'external') relTarget.set(id, target)
    }
  }
  const shared = xlsxSharedStrings(entries)
  const dateStyles = xlsxDateStyles(entries)
  const parts: string[] = []
  for (const sheet of textDecoder.decode(wb.bytes).matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const name = decodeEntities(attrOf(sheet[1], 'name') ?? '工作表')
    const rid = attrOf(sheet[1], 'r:id') ?? attrOf(sheet[1], 'id') ?? ''
    const target = relTarget.get(rid)
    if (!target) continue
    // Target 相对 xl/ 目录；以 / 开头则是包内绝对路径
    const full = target.startsWith('/') ? target.slice(1) : `xl/${target}`
    const leaf = full.split('/').pop()!
    const entry = entries.find((e) => e.path === full) ?? entries.find((e) => e.path.endsWith(leaf))
    if (!entry) continue
    const text = xlsxSheetText(textDecoder.decode(entry.bytes), shared, dateStyles)
    if (text.trim()) parts.push(`【工作表：${name}】\n${text}`)
  }
  if (parts.length === 0) throw new Error('Excel 里没有可读的工作表')
  return parts.join('\n\n')
}

/* ---------------- pptx：幻灯片 = slideN.xml，段落 = <a:p>，文本 = <a:t> ---------------- */

const slideNo = (path: string) => Number(/slide(\d+)\.xml$/i.exec(path)?.[1] ?? 0)

export function pptxText(entries: BundleEntry[]): string {
  const slides = entries
    .filter((e) => /ppt\/slides\/slide\d+\.xml$/i.test(e.path))
    .sort((a, b) => slideNo(a.path) - slideNo(b.path))
  if (slides.length === 0) throw new Error('不是 PowerPoint 演示文稿（zip 里没有幻灯片）')
  const parts = slides.map((slide) => {
    const xml = textDecoder.decode(slide.bytes)
    const paras: string[] = []
    for (const p of xml.matchAll(/<a:p\b[^>]*\/>|<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      const text = decodeEntities(collectT(p[1] ?? '', 'a:t')).replace(/\s+$/, '')
      if (text.trim()) paras.push(text)
    }
    return paras.join('\n')
  })
  return parts.filter(Boolean).join('\n\n')
}

/* ---------------- zip 家族总入口 ---------------- */

const unzipEntries = (bytes: Uint8Array): BundleEntry[] => {
  const offset = findZipOffset(bytes)
  // 解压护栏在中央目录阶段就生效：fflate 的 filter 能拿到解压后大小（originalSize），
  // 超限的条目根本不解，内存放大被挡在门外。被拦的条目不会出现在结果里，
  // 也不会计入「另有 N 个文件」的跳过计数——能抽出的文本照常返回。
  let total = 0
  const files = unzipSync(offset >= 0 ? bytes.subarray(offset) : bytes, {
    filter: (f) => {
      if (f.originalSize <= 0 || f.originalSize > MAX_ENTRY_BYTES) return false
      total += f.originalSize
      return total <= MAX_UNZIPPED_BYTES
    },
  })
  return Object.entries(files)
    .filter(([, data]) => data.length > 0)
    .map(([path, data]) => ({ path, bytes: data }))
}

/** Office 三件套的判据：包里有没有各自的关键 XML */
export function officeKindOf(entries: BundleEntry[]): 'docx' | 'xlsx' | 'pptx' | null {
  const has = (suffix: string) => entries.some((e) => e.path === suffix || e.path.endsWith(`/${suffix}`))
  if (has('word/document.xml')) return 'docx'
  if (has('xl/workbook.xml')) return 'xlsx'
  if (has('ppt/presentation.xml')) return 'pptx'
  return null
}

// 这些直接跳过：媒体/字体/二进制转不了文本，记个数就行
const MEDIA_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?|mp4|m4v|mov|mp3|wav|ogg|webm|flac|woff2?|ttf|otf|eot|exe|dll|so|dylib|dmg|apk|ipa|bin|ico|class|jar|war|7z|rar|gz|tar)$/i
const ZIP_SKIP = [/^__MACOSX\//, /(^|\/)\._/, /(^|\/)\.DS_Store$/i, /\/$/]
const MAX_ENTRY_BYTES = 20 * 1024 * 1024

/**
 * 普通压缩包 → 文本。文本文件直接读；嵌着的 docx / xlsx / pptx / zip / pdf 也解析
 * （嵌套只下钻一层，防套娃）；其余记数跳过。深度 1 用于 zip 内的 zip。
 */
export async function extractZipText(bytes: Uint8Array, depth = 0): Promise<string> {
  let entries: BundleEntry[]
  try {
    entries = unzipEntries(bytes)
  } catch (e) {
    throw new Error(`压缩包解析失败——文件损坏或不是有效 zip（${e instanceof Error ? e.message : String(e)}）`)
  }

  const office = officeKindOf(entries)
  if (office === 'docx') return docxText(entries)
  if (office === 'xlsx') return xlsxText(entries)
  if (office === 'pptx') return pptxText(entries)
  // odt / ods / odp 也是 zip，靠包里的 mimetype 认出来（不看扩展名）
  if (isOdf(entries)) return odfText(entries)

  const blocks: string[] = []
  const skipped: string[] = []
  let skippedCount = 0
  const markSkipped = (path: string) => {
    skippedCount += 1
    if (skipped.length < 3) skipped.push(path)
  }

  for (const entry of entries.sort((a, b) => a.path.localeCompare(b.path))) {
    if (ZIP_SKIP.some((re) => re.test(entry.path))) continue
    if (entry.bytes.length > MAX_ENTRY_BYTES) {
      markSkipped(entry.path)
      continue
    }
    try {
      if (looksLikeImage(entry.bytes) || MEDIA_EXT.test(entry.path)) {
        markSkipped(entry.path)
      } else if (looksLikePdf(entry.bytes)) {
        if (depth >= 1) markSkipped(entry.path)
        // pdfjs 是懒加载的大模块，这里按需拉
        else blocks.push(`【文件：${entry.path}】\n${(await (await import('@/chat/pdf')).extractPdfText(entry.bytes)).text}`)
      } else if (entry.bytes[0] === 0x50 && entry.bytes[1] === 0x4b) {
        if (depth >= 1) markSkipped(entry.path)
        else blocks.push(`【文件：${entry.path}】\n${await extractZipText(entry.bytes, depth + 1)}`)
      } else if (isTextFile(entry.path)) {
        blocks.push(`【文件：${entry.path}】\n${textDecoder.decode(entry.bytes)}`)
      } else {
        markSkipped(entry.path)
      }
    } catch {
      markSkipped(entry.path)
    }
  }

  if (blocks.length === 0) {
    const shown = skipped
      .map((p) => p.split('/').pop())
      .filter(Boolean)
      .slice(0, 3)
      .join('、')
    throw new Error(`压缩包里没有能转成文本的文件（共 ${entries.length} 个${shown ? `，比如 ${shown}` : ''}）`)
  }
  if (skippedCount > 0) blocks.push(`（另有 ${skippedCount} 个文件不是文本，已跳过）`)
  return blocks.join('\n\n')
}
