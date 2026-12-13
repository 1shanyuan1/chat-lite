import { useApp } from '@/chat/store'

/**
 * 作品模型页里选「接一条对话」。
 *
 * 接上就是这条会话的下一轮：前文自然在，问答也记回这条会话。
 * 不接就是独立问答。小页面不用这个控件——它天然属于当前会话，不需要选。
 */
export default function BridgePicker({
  value,
  onChange,
  hintOff = '不接就是独立问答：不带会话前文，也不在会话里留痕。',
  hintOn = '接上就是这条会话的下一轮：前文自然在，问答也会记回会话。',
}: {
  value?: string
  onChange: (id: string | undefined) => void
  hintOff?: string
  hintOn?: string
}) {
  const sessions = useApp((s) => s.sessions)
  const current = value?.trim() ?? ''
  const list = sessions
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 20)

  return (
    <div className="rounded-lg border border-neutral-200 p-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-neutral-700">接一条对话</span>
        {current && (
          <button className="text-[10px] text-neutral-400" onClick={() => onChange(undefined)}>
            断开
          </button>
        )}
      </div>
      <p className="mt-0.5 text-[10px] leading-relaxed text-neutral-400">{current ? hintOn : hintOff}</p>
      <div className="mt-1.5 max-h-[132px] space-y-0.5 overflow-y-auto">
        <button
          className={`w-full truncate rounded px-2 py-1 text-left text-[11px] ${
            current ? 'bg-neutral-50 text-neutral-600' : 'bg-neutral-900 text-white'
          }`}
          onClick={() => onChange(undefined)}
        >
          不接（独立问答）
        </button>
        {list.map((s) => (
          <button
            key={s.id}
            className={`w-full truncate rounded px-2 py-1 text-left text-[11px] ${
              current === s.id ? 'bg-neutral-900 text-white' : 'bg-neutral-50 text-neutral-600'
            }`}
            title={s.title}
            onClick={() => onChange(s.id)}
          >
            {s.title?.trim() || '未命名对话'}
          </button>
        ))}
      </div>
    </div>
  )
}
