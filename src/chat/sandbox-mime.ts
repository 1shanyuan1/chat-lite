/**
 * 沙盒文件的 MIME 表与「是不是二进制资源」的判据。
 *
 * 上传、zip 导入、组装器、桥的 binary 写文件都认这一份，别各自再抄一遍。
 */

export const SANDBOX_MIME: Record<string, string> = {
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

export function extOf(path: string): string {
  return path.includes('.') ? path.slice(path.lastIndexOf('.') + 1).toLowerCase() : ''
}

/** 这个路径是不是二进制资源（图片/字体/音视频）。上传与 zip 导入用它决定按 base64 还是文本存 */
export function isBinaryPath(path: string): boolean {
  const ext = extOf(path)
  return Boolean(SANDBOX_MIME[ext]) && ext !== 'svg'
}
