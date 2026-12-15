import { platform } from '@/platform'
import { buildChatRequest, resolveProtocol, type ProtocolSetting, type WireMessage, type WireTool } from './protocol'
import type { NativeSearchPayload } from './native-search'
import type { Provider } from './providers'
import { parseStream, type Delta } from './sse'

export interface ChatConfig {
  baseUrl: string
  apiKey: string
  model: string
  systemPrompt: string
  /** 'auto' 时按 Base URL 猜协议 */
  protocol: ProtocolSetting
  /** 模型上下文长度，来自 /models，用于超限提醒 */
  contextLimit?: number
  /**
   * 压缩预警：上下文占用到这个百分比就提示「压缩并开新对话」，默认 80。
   * 各家模型的「安全水位」不一样——128k 窗口留 20% 余量和 8k 窗口留 20% 完全是两回事。
   */
  compressAt?: number
  /**
   * 图片保留轮数：请求里只给最近 N 轮（含本轮）带原图，更早的换成占位说明，默认 2。
   * 多模态没有服务端会话状态，历史图片每一轮都会重新计费——DeepSeek 官方 chat-demo
   * 用 Files API 的 file_id 引用解决，但并非每家服务商都有对应能力，这里用通用解。
   * 调大保留更多图像记忆，调小更省；有识图描述的图片不受影响（它本来就是文字）。
   */
  imageResendTurns?: number
  /** 全局提示词包（会话可覆盖） */
  packId?: string
  /** 用户在该角色眼中的称呼，用于替换 {{user}} */
  userName?: string
  /** 我自己的设定：角色扮演时注入，让 {{char}} 知道 {{user}} 是谁 */
  persona?: string
  /** 外观：浅色 / 深色 */
  theme?: 'light' | 'dark'
  /** 圆角风格：圆角 / 直角 */
  corners?: 'round' | 'sharp'
  /**
   * 色组（实验版 ui-next 使用，正式版忽略）：浅 / 深两套锚点各自独立
   * （每套 = 底/中/墨 必填 + 正文/次级/辅助 可选覆盖，显式颜色原样生效）。
   * 不填 = 石墨默认。可选字段，旧数据不受影响；更旧的 { h, s } / 扁平格式读取时兼容。
   */
  palette?: {
    light?: { bg: string; mid: string; ink: string; text?: string; sub?: string; aux?: string }
    dark?: { bg: string; mid: string; ink: string; text?: string; sub?: string; aux?: string }
    bold?: boolean
  }
  /** 消息气泡模式（实验版）：true = 助手回复也用气泡（默认平铺） */
  bubbles?: boolean
  /**
   * 无感渲染（实验）：消息里被包进 ```html / ```svg 围栏的内容默认就地渲染，
   * 沙箱 iframe、无卡片壳、高度跟内容走。关掉之后仍可在代码块上点「渲染」。
   */
  immersiveRender?: boolean
  /**
   * 无感渲染的小页面能不能调 AI（window.cl.ai）。
   *
   * 默认关闭 = 纯静态渲染：小页面只是一段会跑的 HTML，碰不到任何模型，也花不到钱。
   * 打开后渲染的每一块都会注入一个**只含 cl.ai 的桥**——没有改会话变量、没有替你发消息、
   * 没有文件系统，它只能问一句、拿一段回答。
   *
   * 注意：小页面没有"选会话"这回事——它天然属于当前会话，这一问就是会话的下一轮，
   * 前文自然在，问答也会留痕；不需要把历史打包发过去。
   */
  fenceBridge?: boolean
  /**
   * 小页面的模型与采样参数，结构和作品的 model 一样（模型 + 思考档位 + 温度 + 输出上限）。
   *
   * 留空就用**这条会话正在用的模型**——会话本身不带模型字段，它用的就是全局那一份，
   * 所以不需要"选哪条会话"，小页面天然属于当前会话；填了才覆盖，且只影响小页面。
   */
  widgetModel?: {
    baseUrl: string
    model: string
    reasoning?: string
    temperature?: number
    maxTokens?: number
  }
  /** 世界书注入预算（token），默认 12000；常驻条目优先，超预算才丢。 */
  worldBudget?: number
  /** 关键词命中的世界书条目上限，默认 40；常驻条目不计入。 */
  worldEntryLimit?: number
  /**
   * 面板卡缩放（全局）：font = 卡内字号，shell = 整张卡的大小。
   * font 走 iframe 内的 documentElement zoom（文字重排）；shell 走外层等比缩放（窗口变小、留白变大）。
   */
  cardZoom?: { font?: number; shell?: number; height?: number; width?: number }
  /**
   * 设定发展模式（写作专属）：开新会话时把挂载的设定复制成一份发展稿，
   * AI 可以在写作过程中更新它，原卡保持不变。
   */
  settingEvolution?: boolean
  /** 采样参数，全局可调（在输入框的模型面板里） */
  topP?: number
  maxTokens?: number
  /** 采样温度；不设则用服务商默认 */
  temperature?: number
  /** 思考强度档位 */
  reasoningLevel?: string
  /** 联网搜索开关：关 / 上游自带 / 本地源 / Bing 兜底 */
  searchMode?: 'off' | 'native' | 'local' | 'bing'
  /** @deprecated 旧字段，仅在读取时兼容 */
  webSearch?: boolean
  /** 专门用于搜索的 DeepSeek key；留空则复用模型 key（仅当服务商是 DeepSeek） */
  searchApiKey?: string
  /** 本地搜索用哪个源；auto = 有 key 用 DeepSeek，没有就用内置 Bing */
  searchSource?: 'auto' | 'deepseek' | 'bing' | 'custom' | 'native'
  /** 自定义搜索接口：地址里可用 {{query}}，请求体里可用 {{query}}/{{count}} */
  searchCustom?: {
    url: string
    method?: 'GET' | 'POST'
    key?: string
    /** 额外请求头，JSON 文本；值里可用 {{key}} */
    headers?: string
    /** 请求体模板；留空则用 {"query":"{{query}}","count":{{count}}} */
    body?: string
  }
  /**
   * 辅助模型：从「已添加的服务商」里挑，留空则用当前对话的服务商。
   * enabled 是独立开关——没配默认关，配了也可以随时关掉。
   */
  visionModel?: AuxiliaryModel
  /** 辅助搜索模型：同上 */
  searchModel?: AuxiliaryModel
  /** 用过的服务商 Key（baseUrl → key），供辅助模型挑选 */
  credentials?: Record<string, string>
  /**
   * 用户自己添加的服务商，随设置一起落本机（localStorage）。
   * 只是地址/协议/默认模型的名片——Key 仍走 credentials，不复制一份。
   */
  customProviders?: Provider[]
  /**
   * 长记忆：只在极简模式下生效。
   * 打开后模型能读写本机记忆文件，界面上只显示成品回答。
   */
  longMemory?: boolean
  /**
   * 画像的 token 预算（默认 PROFILE_BUDGET = 6000）：AI 在预算内自由经营记忆
   * （追加、合并、淘汰、重组），超出从最旧的条目开始丢。预算越大记得越多，
   * 但画像每轮都注入 system，token 成本也跟着涨。
   */
  memoryBudget?: number
  /**
   * 创造模式（只在极简模式出现，默认关闭）：打开后侧边栏出现「沙盒」，
   * 模型能读写所选项目里的 HTML / CSS / JS，写完直接预览。
   * 沙盒不是内容策略隔离区——作品可以引外链 CDN，也可能把数据发到外部；
   * 首次进入沙盒会明确提示一次，别把它当"绝对安全"。
   */
  creativeMode?: boolean
  /**
   * 新会话默认的创造模式权限：'project' 只改当前作品、'free' 跨作品。
   * 会话里可以单独改；这里只是起始页还没建会话时的兜底，以及新会话的初值。
   */
  sandboxMode?: 'project' | 'free'
  /**
   * 玩具模型：沙盒作品里调 AI 时用哪个。留空跟随当前对话；
   * 单独选是为了让聊天切模型时作品行为不漂移。
   */
  sandboxModel?: AuxiliaryModel
  /**
   * 允许作品发网络图片：作品在 cl.ai 的内容片段里给 https 图片地址时，由 App 代下再交给模型。
   * 关着只收 data: 内嵌图片。打开相当于让作品指挥 App 访问任意外链（作品自己 fetch 受 CORS 管，
   * App 代下不受），所以默认关、要用户明确打开。
   */
  sandboxRemoteImages?: boolean
  /**
   * LaTeX 公式渲染的额外能力，默认全关（实现见 src/ui/katex-options.ts）：
   * - shim：内置「美化包兼容宏包」（`\mbox`、`\vspace`、符号类垫片）
   * - macros：自定义宏，JSON 或一行一个 \def
   * - images：放行 `\includegraphics` 真图片（仅 http/https）
   */
  latex?: {
    shim?: boolean
    macros?: string
    images?: boolean
  }
  /** 运行时字段：上游自带搜索的参数，不落库 */
  nativeSearch?: NativeSearchPayload
}

export interface AuxiliaryModel {
  enabled?: boolean
  /** 服务商地址；留空表示用当前对话的服务商 */
  baseUrl?: string
  /** 模型名；留空表示用当前对话的模型 */
  model?: string
}

/** 请求历史里的一条消息，与协议层共用同一套形状 */
export type WireTurn = WireMessage

export async function* streamChat(
  history: WireTurn[],
  config: ChatConfig,
  signal: AbortSignal,
  tools?: WireTool[]
): AsyncGenerator<Delta> {
  const protocol = resolveProtocol(config.protocol, config.baseUrl)
  // OpenRouter 的 :online 是拼在模型名上的
  const model = config.model + (config.nativeSearch?.modelSuffix ?? '')

  const run = (includeUsage: boolean) =>
    parseStream(
      protocol,
      platform().stream(
        buildChatRequest(protocol, config, {
          model,
          messages: history,
          system: config.systemPrompt || undefined,
          topP: config.topP,
          maxTokens: config.maxTokens,
          temperature: config.temperature,
          reasoningLevel: config.reasoningLevel,
          tools,
          nativeSearch: config.nativeSearch,
          stream: true,
          // Gemini 与 Anthropic 原生协议自带 usage，不需要这个开关
          includeUsage: includeUsage && protocol === 'openai',
        }),
        signal
      )
    )

  let started = false
  try {
    for await (const delta of run(true)) {
      started = true
      yield delta
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 少数网关不认 stream_options，去掉再试一次
    if (!started && /stream_options|include_usage/i.test(message)) {
      for await (const delta of run(false)) {
        started = true
        yield delta
      }
      return
    }
    throw error
  }
}

/** 一次性拿完整文本，用于摘要压缩 */
export async function completeText(
  history: WireTurn[],
  config: ChatConfig,
  signal: AbortSignal
): Promise<string> {
  let text = ''
  for await (const delta of streamChat(history, config, signal)) {
    if (delta.content) text += delta.content
  }
  return text
}
