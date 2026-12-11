import { unzipSync } from 'fflate'
import { bundleProject, isBinaryPath, normalizePath } from './sandbox'

/**
 * 把一个 zip / 一组文件读成「作品的文件」。
 *
 * 三条硬规矩，都来自「换个文件就能玩」这个诉求：
 *   1. 必须有 .html 入口——没有入口的东西不是作品，预览也渲染不了。
 *   2. 入口引用的本地文件必须都在包里。缺一个就是半截作品，不如当场拒绝，
 *      免得用户导入后看到白屏还不知道为什么。
 *   3. 越界路径（../）、绝对路径、文件数超限、单文件超 2MB、总量超 20MB 一律拒绝。
 */

/** 单文件上限：base64 之后会膨胀 1/3，存进库还要再乘 */
const MAX_FILE_BYTES = 2 * 1024 * 1024
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const MAX_FILES = 120

export interface ImportedFile {
  path: string
  content: string
}

export interface ImportResult {
  ok: boolean
  error?: string
  files: ImportedFile[]
  /** zip 导入时识别出来的入口；单文件上传时为 undefined */
  entry?: string
  warnings: string[]
}

/** zip 里那些不是作品内容的东西 */
const SKIP = /^(__MACOSX\/|\.DS_Store$|.*\/\.DS_Store$|.*\/\._.*|\._.*)/

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

/** 路径像不像二进制；是就按 base64 处理，不是就按 utf-8 文本读 */
function decode(path: string, bytes: Uint8Array): string {
  const text = new TextDecoder('utf-8').decode(bytes)
  if (!isBinaryPath(path)) return text
  const trimmed = text.trim()
  // 作品把 ImageReader 的 data URL 原样存进文件时，只取后面的 base64 部分
  const dataAt = /^data:[^,]*;base64,/i.exec(trimmed)
  if (dataAt) return trimmed.slice(dataAt[0].length).replace(/\s+/g, '')
  // 作品导出的 zip 里，图片本来就是 base64 文本。再编一次就成乱码了。
  if (trimmed && /^[A-Za-z0-9+/=\r\n]+$/.test(trimmed)) return trimmed.replace(/\s+/g, '')
  return toBase64(bytes)
}

function tooBig(size: number): string {
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

/** 按大小与数量做统一体检；通过就返回 null */
function checkLimits(files: ImportedFile[], sizes: number[]): string | null {
  if (files.length > MAX_FILES) return `文件太多（${files.length} 个），上限 ${MAX_FILES} 个`
  let total = 0
  for (let i = 0; i < sizes.length; i++) {
    if (sizes[i] > MAX_FILE_BYTES) return `「${files[i].path}」太大了（${tooBig(sizes[i])}），单个文件上限 2 MB`
    total += sizes[i]
  }
  if (total > MAX_TOTAL_BYTES) return `这个包太大了（${tooBig(total)}），上限 20 MB`
  return null
}

/** 从 zip 解出来的文件里挑入口：根目录 index.html > 根目录任意 html > 任意 html */
export function pickEntry(files: Array<{ path: string }>): string | null {
  const htmls = files.filter((f) => /\.html?$/i.test(f.path))
  if (htmls.length === 0) return null
  return (
    htmls.find((f) => f.path === 'index.html')?.path ??
    htmls.find((f) => !f.path.includes('/'))?.path ??
    htmls[0].path
  )
}

/**
 * 校验入口页引用的本地资源是不是都在。
 * 缺文件直接拒绝——「完整的文件体系」这个要求就是在这里落地的。
 */
function checkBundle(files: ImportedFile[], entry: string): { error?: string; warnings: string[] } {
  const bundle = bundleProject(
    files.map((f) => ({ projectId: 'import', path: f.path, content: f.content, updatedAt: 0 })),
    entry
  )
  if (bundle.missing.length > 0) {
    return {
      error: `入口页 ${entry} 引用了包里没有的文件：${bundle.missing.slice(0, 6).join('、')}${
        bundle.missing.length > 6 ? ' 等' : ''
      }`,
      warnings: [],
    }
  }
  return { warnings: bundle.warnings }
}

/** 解一个 zip：返回可写入作品的文件清单 */
export function importZip(bytes: Uint8Array): ImportResult {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    return { ok: false, files: [], warnings: [], error: '这个 zip 解不开：可能加密了，或者不是标准 zip' }
  }

  const files: ImportedFile[] = []
  const sizes: number[] = []
  for (const [rawName, data] of Object.entries(entries)) {
    if (rawName.endsWith('/') || SKIP.test(rawName)) continue
    const path = normalizePath(rawName)
    if (!path) {
      return { ok: false, files: [], warnings: [], error: `包里有一个不能要的路径：${rawName}` }
    }
    files.push({ path, content: decode(path, data) })
    sizes.push(data.length)
  }

  if (files.length === 0) {
    return { ok: false, files: [], warnings: [], error: '这个 zip 是空的' }
  }

  const limitError = checkLimits(files, sizes)
  if (limitError) return { ok: false, files: [], warnings: [], error: limitError }

  const entry = pickEntry(files)
  if (!entry) {
    return {
      ok: false,
      files: [],
      warnings: [],
      error: '包里没有 .html 文件。作品需要一个入口页（比如 index.html），纯素材包不能当作品。',
    }
  }

  const checked = checkBundle(files, entry)
  if (checked.error) return { ok: false, files: [], warnings: [], error: checked.error }

  return { ok: true, files, entry, warnings: checked.warnings }
}

/** 从浏览器的 FileList / File[] 读（作品页「上传」用，不要求有入口） */
export async function importFiles(list: ArrayLike<File>): Promise<ImportResult> {
  const files: ImportedFile[] = []
  const sizes: number[] = []
  for (let i = 0; i < list.length; i++) {
    const file = list[i]
    const path = normalizePath(file.name)
    if (!path) {
      return { ok: false, files: [], warnings: [], error: `文件名不能用：「${file.name}」（不能有路径分隔符或 ..）` }
    }
    if (files.some((f) => f.path === path)) {
      return { ok: false, files: [], warnings: [], error: `一次选了两个同名文件：${path}` }
    }
    const buffer = new Uint8Array(await file.arrayBuffer())
    files.push({ path, content: decode(path, buffer) })
    sizes.push(buffer.length)
  }
  if (files.length === 0) return { ok: false, files: [], warnings: [], error: '没有选文件' }

  const limitError = checkLimits(files, sizes)
  if (limitError) return { ok: false, files: [], warnings: [], error: limitError }
  return { ok: true, files, warnings: [] }
}

/** 作品里的「文件夹」：从路径推到顶层目录，给文件列表分组用 */
export function topFolder(path: string): string {
  const at = path.indexOf('/')
  return at >= 0 ? path.slice(0, at + 1) : ''
}
