import type { ChatConfig, WireTurn } from '@/chat/client'
import { streamChat } from '@/chat/client'
import {
  AI_MAX_MESSAGE_CHARS,
  AI_MAX_MESSAGES,
  AI_MAX_SYSTEM_CHARS,
  AI_MAX_TOTAL_CHARS,
} from './sandbox-bridge'
import { beginSandboxCall, endSandboxCall, resolveSandboxTarget, sandboxChatConfig, takeSandboxQuota } from './sandbox-ai'

/**
 * 小页面问 AI 的兜底路径——只在还没有当前会话时才走这里。
 *
 * 有会话时，小页面走 store.sendSandbox：那一问就是会话的下一轮，前文自然在、问答留痕。
 * 这里处理的是「空的新对话，还没有前文可接」的情况，只能做一次独立问答。
 *
 * 没有 projectId：所以没有文件工具、不进沙盒列表、也不是项目。
 * 所有小页面共用一个作用域做配额和并发计数——它们是同一种东西，分开算没有意义。
 */
const SCOPE = 'fence'

/** 小页面只发纯文字（图片走作品那条桥），所以不复用 SandboxAiMessage 的 images 字段 */
export interface FenceAiMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface FenceAiRequest {
  messages: FenceAiMessage[]
  system?: string
  temperature?: number
}

/**
 * 来自 iframe 的数据一律当不可信输入。
 * 长度、条数、角色、温度全部夹一遍；任何一项不对就当没这个请求。
 */
export function parseFenceAi(raw: Record<string, unknown>): FenceAiRequest | null {
  if (!Array.isArray(raw.messages) || raw.messages.length === 0) return null
  if (raw.messages.length > AI_MAX_MESSAGES) return null
  const messages: FenceAiMessage[] = []
  let total = 0
  for (const item of raw.messages) {
    if (!item || typeof item !== 'object') return null
    const row = item as Record<string, unknown>
    if (typeof row.content !== 'string') return null
    const content = row.content.slice(0, AI_MAX_MESSAGE_CHARS)
    if (!content.trim()) continue
    total += content.length
    if (total > AI_MAX_TOTAL_CHARS) return null
    const role = row.role === 'assistant' || row.role === 'system' ? row.role : 'user'
    messages.push({ role, content })
  }
  if (messages.length === 0) return null
  const system = raw.system == null ? undefined : String(raw.system).slice(0, AI_MAX_SYSTEM_CHARS)
  const temperature =
    typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)
      ? Math.min(2, Math.max(0, raw.temperature))
      : undefined
  return { messages, system, temperature }
}

/**
 * 跑一次没有会话可接的小页面提问。
 *
 * 没有前文可带，也不往任何会话写——等真有会话了，走的是 store.sendSandbox。
 * 模型用 `widgetModel`，留空就跟全局那套配置同一个模型。
 */
export async function runFenceAi(
  config: ChatConfig,
  request: FenceAiRequest,
  signal: AbortSignal,
  onDelta?: (text: string) => void
): Promise<string> {
  const target = resolveSandboxTarget(config, { model: config.widgetModel })
  if (!target) throw new Error('还没配置可用的服务商 / Key')

  const quota = takeSandboxQuota(SCOPE)
  if (!quota.ok) throw new Error(`一分钟内问得太多，${Math.ceil(quota.waitMs / 1000)} 秒后再试`)
  if (!beginSandboxCall(SCOPE)) throw new Error('上一轮还没结束，等它回来再问')

  try {
    const fresh: WireTurn[] = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }))
    if (fresh.length === 0) throw new Error('没有可发送的内容')

    let text = ''
    for await (const delta of streamChat(fresh, sandboxChatConfig(target, request), signal)) {
      if (delta.content) {
        text += delta.content
        onDelta?.(delta.content)
      }
    }
    return text
  } finally {
    endSandboxCall(SCOPE)
  }
}
