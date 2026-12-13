import type { ChatConfig, WireTurn } from '@/chat/client'
import { streamChat } from '@/chat/client'
import { keyForProvider } from '@/chat/credentials'
import type { SandboxAiMessage } from './sandbox-bridge'

/**
 * 作品调 AI 的那条路。
 *
 * 两个刻意的决定：
 *   1. 请求配置是「干净的」——不继承聊天里的 systemPrompt、思考档位、maxTokens、topP、搜索开关。
 *      否则用户把聊天的思考档位拉到最高、预算调到最大，玩具每问一句都按那个烧。
 *   2. 模型可以由用户单独指定（sandboxModel）。留空就跟随当前对话；指定了就永远用它，
 *      聊天里切模型不会让玩具的行为莫名其妙地漂移。
 */

export interface SandboxTarget {
  baseUrl: string
  apiKey: string
  model: string
  /** true = 用户单独给玩具选了模型 */
  dedicated: boolean
  /** 作品里设的思考档位（含 'off'）；空 = 不传 */
  reasoning?: string
  temperature?: number
  maxTokens?: number
}

/**
 * 解析玩具这次请求该打哪个地址/Key/模型；缺 Key 或缺模型返回 null（调用方要回一句人话）。
 *
 * 优先级：作品自己选的模型 → 全局「玩具模型」→ 跟随当前对话。
 * 项目级必须压在前面：「这个作品用便宜的模型跑」是最常见的诉求。
 */
export function resolveSandboxTarget(
  config: ChatConfig,
  project?: {
    model?: { baseUrl?: string; model?: string; reasoning?: string; temperature?: number; maxTokens?: number }
  } | null
): SandboxTarget | null {
  const own = project?.model
  const ownModel = own?.model?.trim() ?? ''
  const aux = config.sandboxModel
  const auxEnabled = Boolean(aux?.enabled && aux?.model?.trim())

  const pickedBase = ownModel ? own?.baseUrl ?? '' : auxEnabled ? aux?.baseUrl ?? '' : ''
  const pickedModel = ownModel || (auxEnabled ? String(aux?.model).trim() : '')

  const baseUrl = pickedBase.trim() || config.baseUrl || ''
  const model = pickedModel || config.model
  if (!baseUrl.trim() || !model) return null
  const apiKey = keyForProvider(config, baseUrl) ?? ''
  if (!apiKey.trim()) return null
  return {
    baseUrl,
    apiKey,
    model,
    dedicated: Boolean(pickedModel),
    /*
     * 作品没单独选模型 = 跟随会话，那思考/温度/上限也该跟会话——
     * 用户在会话栏选了「高」，作品问 AI 就该是高，不能悄悄退回服务商默认。
     * 只有作品自己选了模型时，才用作品自己的那套采样参数。
     */
    reasoning: ownModel ? own?.reasoning : config.reasoningLevel,
    temperature: ownModel ? own?.temperature : config.temperature,
    maxTokens: ownModel ? own?.maxTokens : config.maxTokens,
  }
}

/** 给模型看的说明：玩具没有系统提示词时用它，避免模型不知道自己在干什么 */
const FALLBACK_SYSTEM =
  '你是一个嵌在小工具里的助手。回答要短，直接给结果，不要解释你在做什么，也不要问用户要不要继续。'

export interface SandboxAiRequest {
  messages: SandboxAiMessage[]
  system?: string
  temperature?: number
}

/** 拼一个只属于这次玩具调用的配置：除地址/Key/模型外，一律不继承聊天设置 */
export function sandboxChatConfig(target: SandboxTarget, request: SandboxAiRequest): ChatConfig {
  return {
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    model: target.model,
    systemPrompt: request.system?.trim() || FALLBACK_SYSTEM,
    protocol: 'auto',
    temperature: request.temperature ?? target.temperature ?? 0.7,
    searchMode: 'off',
    longMemory: false,
    settingEvolution: false,
    creativeMode: false,
    visionModel: undefined,
    searchModel: undefined,
    sandboxModel: undefined,
    nativeSearch: undefined,
    reasoningLevel: target.reasoning || undefined,
    maxTokens: target.maxTokens,
    topP: undefined,
  }
}

/** 逐片产出文本；出错抛异常，由调用方转成 cl-ai-error */
export async function* runSandboxAi(
  target: SandboxTarget,
  request: SandboxAiRequest,
  signal: AbortSignal
): AsyncGenerator<string> {
  const history: WireTurn[] = request.messages
    .filter((m) => m.content.trim().length > 0)
    .map((m) => ({ role: m.role, content: m.content }))
  if (history.length === 0) throw new Error('没有可发送的内容')
  for await (const delta of streamChat(history, sandboxChatConfig(target, request), signal)) {
    if (delta.content) yield delta.content
  }
}


/* ---------------- 护栏：一个写错的玩具不该刷爆账单 ---------------- */

const QUOTA_WINDOW_MS = 60_000
/** 每个作品每分钟最多问几次 */
const QUOTA_LIMIT = 20
/** 同一个作品同时最多几个在飞 */
const MAX_INFLIGHT = 2

const quota = new Map<string, number[]>()
const inflight = new Map<string, number>()

export function takeSandboxQuota(projectId: string, limit = QUOTA_LIMIT): { ok: boolean; waitMs: number } {
  const now = Date.now()
  const list = (quota.get(projectId) ?? []).filter((t) => now - t < QUOTA_WINDOW_MS)
  if (list.length >= limit) {
    quota.set(projectId, list)
    return { ok: false, waitMs: Math.max(1000, QUOTA_WINDOW_MS - (now - list[0])) }
  }
  list.push(now)
  quota.set(projectId, list)
  return { ok: true, waitMs: 0 }
}

export function beginSandboxCall(projectId: string): boolean {
  const n = inflight.get(projectId) ?? 0
  if (n >= MAX_INFLIGHT) return false
  inflight.set(projectId, n + 1)
  return true
}

export function endSandboxCall(projectId: string): void {
  const n = (inflight.get(projectId) ?? 1) - 1
  if (n <= 0) inflight.delete(projectId)
  else inflight.set(projectId, n)
}

/** 作品被关掉、或用户点「停止」时清空计数，下次打开不用等窗口过去 */
export function resetSandboxLimits(projectId?: string): void {
  if (projectId) {
    quota.delete(projectId)
    inflight.delete(projectId)
    return
  }
  quota.clear()
  inflight.clear()
}
