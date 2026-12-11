import { strToU8, zipSync } from 'fflate'
import type { SandboxFile } from '@/db'

/**
 * 把作品导成 zip——和「导入 zip」是一对，用来把玩法传给别人。
 *
 * 文件里二进制资源本身就是 base64 文本，这里按文本写进 zip；
 * 对面导入时 sandbox-import 会认出它已经是 base64，不会二次编码。
 */
export function projectZip(files: SandboxFile[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  for (const file of files) {
    entries[file.path] = strToU8(file.content)
  }
  return zipSync(entries, { level: 6 })
}

/** 文件名：作品名做一层清洗，免得导出后对方系统不认 */
export function projectZipName(name: string): string {
  const clean = name.replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 40)
  return `${clean || '沙盒作品'}.zip`
}
