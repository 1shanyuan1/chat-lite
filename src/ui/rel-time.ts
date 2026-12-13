/**
 * 作品列表与气泡卡片共用的相对时间。
 * 两处口径必须一致，否则同一个作品在两个位置显示不同时间，用户会以为数据不对。
 */
export function timeLabel(at: number): string {
  if (!at) return '还没改过'
  const diff = Date.now() - at
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 172_800_000) return '昨天'
  const d = new Date(at)
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`
}
