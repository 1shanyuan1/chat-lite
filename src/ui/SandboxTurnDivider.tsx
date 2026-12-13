import { useState } from 'react'
import type { ChatTurn, TurnVariant } from '@/db'
import { useApp } from '@/chat/store'
import Markdown from '@/ui/Markdown'

/**
 * 作品通过桥问了一次 AI。
 *
 * 它不是用户说的话，也不是正常的助手回复，所以不用气泡：一条细线中间夹一行灰字，
 * 默认折叠。折叠是为了别让记录被一堆玩具的问答淹没——但 "作品问过一次" 这件事必须
 * 看得见，否则用户回头会以为它凭空生成过内容。
 */
export default function SandboxTurnDivider({ turn, variant }: { turn: ChatTurn; variant: TurnVariant }) {
  const [open, setOpen] = useState(false)
  const openSandbox = useApp((s) => s.openSandbox)
  const origin = variant.origin
  const name = origin?.projectName || '作品'
  const date = new Date(turn.createdAt)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const question = variant.user.content
  const answer = variant.assistant?.content ?? ''

  return (
    <div className="mb-4">
      <div className="flex items-center gap-2 text-[10px] text-neutral-400">
        <span className="h-px flex-1 bg-neutral-200" />
        <button className="shrink-0 active:text-neutral-600" onClick={() => setOpen((v) => !v)}>
          作品「{name}」问了一次 AI · {time}
        </button>
        <span className="h-px flex-1 bg-neutral-200" />
      </div>

      {open && (
        <div className="mt-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
          {question.trim() && (
            <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-neutral-600">{question}</p>
          )}
          {answer.trim() && (
            <div className="mt-1.5 border-t border-neutral-200 pt-1.5">
              <Markdown content={answer} className="md text-[13px] leading-[1.7]" />
            </div>
          )}
          <div className="mt-1.5 flex items-center gap-3">
            <button className="text-[10px] text-neutral-400 active:text-neutral-600" onClick={() => setOpen(false)}>
              收起
            </button>
            {origin?.projectId && (
              <button
                className="text-[10px] text-neutral-400 active:text-neutral-600"
                onClick={() => openSandbox(origin.projectId)}
              >
                打开作品
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
