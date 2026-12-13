import type { Usage } from '@/chat/tokens'
import type { Attachment } from '@/chat/attachments'
import type { WebSource } from '@/chat/web-search-types'
import type { GroupConfig } from '@/chat/group'

export type Role = 'user' | 'assistant'

/**
 * 沙盒项目：一个作品 = 一组文件 + 一个入口页。
 * 项目之间的文件互不可见，模型工具也只能动当前绑定的那一个。
 */
export interface SandboxProject {
  id: string
  name: string
  /** 入口文件路径，默认 index.html */
  entry: string
  /**
   * 这个作品单独用的模型与采样参数。
   * 留空 = 用沙盒列表里那个全局默认；全局也空 = 跟随当前对话。
   */
  model?: {
    baseUrl: string
    model: string
    /** 思考档位 id（含 'off'）；空 = 不传，按服务商默认 */
    reasoning?: string
    /** 0–2；空 = 0.7 */
    temperature?: number
    /** 单次输出上限；空 = 服务商默认 */
    maxTokens?: number
    /**
     * 桥：把作品接到哪条会话上。设了就共用那条会话的历史，
     * 模型回退到全局配置（会话本身不带模型），并且这次问答会写回那条会话。
     */
    bridgeSessionId?: string
  }
  /** 显式建的空目录：文件路径推导不出来的目录（空文件夹）靠它保留 */
  folders?: string[]
  createdAt: number
  updatedAt: number
}

/**
 * 沙盒里的一个文件。表里只存文本；图片、字体这类二进制以 base64 存进 content，
 * 组装时（src/chat/sandbox.ts）按扩展名转成 data URL。
 */
export interface SandboxFile {
  projectId: string
  path: string
  content: string
  updatedAt: number
}

/** 作品自己的小状态（记分、待办、上次选的颜色）：键值都是文本，按项目隔离 */
export interface SandboxKvRow {
  projectId: string
  key: string
  value: string
}

/** 文件的历史版本：每次写入前把旧内容存一份，每个文件只留最近若干条 */
export interface SandboxSnapshot {
  id: string
  projectId: string
  path: string
  content: string
  createdAt: number
}

/** 每个文件最多留几版历史（再多也没人翻，还占库） */
const SNAPSHOTS_PER_FILE = 10

/** 按「项目 + 路径」分组，只留最近 N 版，其余丢掉 */
function trimSnapshots(list: SandboxSnapshot[]): SandboxSnapshot[] {
  const groups = new Map<string, SandboxSnapshot[]>()
  for (const snap of list) {
    const key = `${snap.projectId}\u0000${snap.path}`
    const bucket = groups.get(key)
    if (bucket) bucket.push(snap)
    else groups.set(key, [snap])
  }
  const keep = new Set<string>()
  for (const bucket of groups.values()) {
    bucket.sort((a, b) => a.createdAt - b.createdAt)
    for (const snap of bucket.slice(-SNAPSHOTS_PER_FILE)) keep.add(snap.id)
  }
  return list.filter((snap) => keep.has(snap.id))
}

/** 创造模式的权限：锁一个作品 / 跨作品 / 显式关闭。定义在数据层，因为它是会话字段 */
export type SandboxMode = 'project' | 'free' | 'off'

export interface Session {
  id: string
  title: string
  updatedAt: number
  /** 会话级系统提示词（压缩接续时会把摘要写进这里） */
  systemPrompt?: string
  /** 绑定的提示词包，缺省时用全局设置 */
  packId?: string
  /** 绑定的角色卡（旧字段，仅用于迁移读取） */
  characterId?: string
  /** 挂载的设定文件，可多个 */
  settingIds?: string[]
  /** 绑定的提示词；不选就是不带提示词 */
  promptId?: string
  /** 用户手动改过标题；置 true 后不再被第一句话自动覆盖 */
  titleLocked?: boolean
  /** 压缩续接时写下的前情摘要；界面上可以展开看，也拼进了 systemPrompt */
  recap?: string
  /** 卡变量树（P3）：模型在回复里用 <UpdateVariable> 报状态变化，这里存应用后的结果 */
  variables?: Record<string, unknown>
  /** 酒馆式群聊配置；没有表示单聊（老会话挂多张卡时按默认群聊处理） */
  group?: GroupConfig
  /**
   * 这条会话的创造模式权限：'project' 只能改当前作品、'free' 可以跨作品、'off' 显式关掉。
   * 缺省表示还没选过，跟随全局设置——老会话都走这条，所以不动存储也能平滑迁移。
   */
  sandboxMode?: SandboxMode
}

export interface TurnUser {
  content: string
  /** 图片与文本附件；老数据没有这个字段 */
  attachments?: Attachment[]
}

export interface TurnAssistant {
  content: string
  reasoning?: string
  /** 从发出请求到收完的总耗时（含思考与工具轮次），毫秒 */
  durationMs?: number
  /** 这一轮实际用的思考档位；undefined 表示没设置 */
  reasoningLevel?: string
  /** 这个模型当时有没有档位/开关可调；没有就不显示状态标签 */
  reasoningSupported?: boolean
  model?: string
  usage?: Usage
  interrupted?: boolean
  /** 这一轮注入的世界书条目（截断后的开头），用来核对设定有没有生效 */
  worldEntries?: string[]
  /** 消息级变量（酒馆生态）：这条回复的 <UpdateVariable> 应用后的变量树快照 */
  variables?: Record<string, unknown>
  /** 群聊发言者：这条回复属于哪个角色（从回复的「**名字**：」或用户 @点名 提取） */
  speaker?: string
  /** 这一轮里执行过的工具调用（目前只有 web_search） */
  toolCalls?: ToolCallRecord[]
  /** 上游自带搜索返回的来源；native 模式用 */
  sources?: WebSource[]
}

export interface ToolCallRecord {
  id: string
  name: string
  /** 模型给的原始参数 JSON */
  arguments: string
  /** 回传给模型的工具输出 */
  result: string
  /** 结构化来源，用于界面展示 */
  sources?: WebSource[]
  error?: string
}

/** 一轮 = 一次提问 + 一次回答；variants 里存的是互相替代的版本 */
export interface TurnVariant {
  user: TurnUser
  assistant?: TurnAssistant
  /**
   * 生成这一版时，前面每一轮用的是第几版（按 idx 从 0 开始，不含本轮）。
   *
   * 有了它才能回答「这一版从哪来」：切换过早期版本之后，当前激活链
   * 不一定还是它当时依赖的那条。老记录没有这个字段，只能退回当前链。
   */
  path?: number[]
  /**
   * 这轮的来源。有值表示不是用户直接打的，而是某个作品通过桥问的一次 AI：
   * 记录里渲染成一条分隔线状态，不进正常气泡；历史里照样参与上下文。
   */
  origin?: { kind: 'sandbox'; projectId: string; projectName?: string }
}

export interface ChatTurn {
  id: string
  sessionId: string
  idx: number
  variants: TurnVariant[]
  active: number
  createdAt: number
}

/** 记忆文件：画像、会话索引、用户反馈 */
export type MemoryKind = 'profile' | 'index' | 'feedback'

export interface MemoryRecord {
  kind: MemoryKind
  /** profile 用 'main'；index 用 sessionId；feedback 用 turnId */
  key: string
  body: string
  updatedAt: number
}

export interface SearchHit {
  sessionId: string
  sessionTitle: string
  turnId: string
  idx: number
  text: string
  /** 命中的是提问还是回答（与浏览定位一致） */
  field: 'user' | 'assistant'
}

export interface Repo {
  listSessions(): Promise<Session[]>
  createSession(
    title: string,
    systemPrompt?: string,
    packId?: string,
    settingIds?: string[],
    promptId?: string,
    recap?: string
  ): Promise<Session>
  renameSession(id: string, title: string, lock?: boolean): Promise<void>
  setSessionPack(id: string, packId: string): Promise<void>
  /** 会话的创造模式权限；传 null 清掉，恢复成跟随全局 */
  setSessionSandboxMode(id: string, mode: SandboxMode | null): Promise<void>
  /** 补挂设定：会话已经建好、但还没说话时用（起始页勾卡后直接发送） */
  setSessionSettings(id: string, settingIds: string[]): Promise<void>
  setSessionVariables(id: string, variables: Record<string, unknown>): Promise<void>
  setSessionGroup(id: string, group?: GroupConfig): Promise<void>
  setSessionPrompt(id: string, promptId?: string): Promise<void>
  deleteSession(id: string): Promise<void>
  listTurns(sessionId: string): Promise<ChatTurn[]>
  appendTurn(turn: ChatTurn): Promise<void>
  updateTurn(turn: ChatTurn): Promise<void>
  deleteTurnsFrom(sessionId: string, fromIdx: number): Promise<void>
  search(query: string, limit?: number): Promise<SearchHit[]>
  listMemory(kind?: MemoryKind): Promise<MemoryRecord[]>
  putMemory(record: MemoryRecord): Promise<void>
  deleteMemory(kind?: MemoryKind): Promise<void>

  /* ---- 沙盒（创造模式的作品） ---- */
  listSandboxProjects(): Promise<SandboxProject[]>
  /** 建项目时一次带上初始文件，省一轮往返；文件路径由调用方用 starterFiles() 给 */
  createSandboxProject(
    name: string,
    entry: string,
    files: Array<{ path: string; content: string }>
  ): Promise<SandboxProject>
  renameSandboxProject(id: string, name: string): Promise<void>
  setSandboxEntry(id: string, entry: string): Promise<void>
  /** 给这个作品单独指定模型与采样参数；传 null 恢复成跟随全局默认 */
  setSandboxModel(id: string, model: SandboxProject['model'] | null): Promise<void>
  deleteSandboxProject(id: string): Promise<void>
  listSandboxFiles(projectId: string): Promise<SandboxFile[]>
  /**
   * 只数个数，不取内容。作品列表要显示「4 文件」，但 listSandboxFiles 会把整份内容一起读出来，
   * 大作品上是几 MB 的事；这里只让库回答一个数字。
   */
  countSandboxFiles(projectId: string): Promise<number>
  /** 写文件（有则覆盖），同时把项目的 updatedAt 推到当前时间 */
  putSandboxFile(projectId: string, path: string, content: string): Promise<void>
  deleteSandboxFile(projectId: string, path: string): Promise<void>
  /** 移动 / 重命名文件；目标已存在时返回 false，不覆盖 */
  moveSandboxFile(projectId: string, from: string, to: string): Promise<boolean>
  /** 建空目录；已存在返回 false */
  addSandboxFolder(projectId: string, path: string): Promise<boolean>
  /** 删空目录；里面还有文件时返回 false */
  removeSandboxFolder(projectId: string, path: string): Promise<boolean>

  /* ---- 沙盒的键值存储：作品自己的小状态（记分、待办、上次设置） ---- */
  getSandboxKv(projectId: string, key: string): Promise<string | null>
  putSandboxKv(projectId: string, key: string, value: string): Promise<void>
  deleteSandboxKv(projectId: string, key: string): Promise<void>

  /* ---- 文件历史：写入前自动留一版，给「AI 改坏了」兜底 ---- */
  listSandboxSnapshots(projectId: string, path?: string): Promise<SandboxSnapshot[]>
  /** 把某个历史版本写回文件（恢复前的当前内容也会再存一版，所以恢复本身可逆） */
  restoreSandboxSnapshot(projectId: string, snapshotId: string): Promise<boolean>

  clearAll(): Promise<void>
}

export const newId = (): string => crypto.randomUUID()

/** setting_ids 存成 JSON 文本，兼容空值 */
export function parseIds(raw: unknown): string[] {
  if (raw == null) return []
  try {
    const list = JSON.parse(String(raw)) as unknown
    return Array.isArray(list) ? list.map(String) : []
  } catch {
    return []
  }
}

/** 卡变量树存成 JSON 文本，兼容空值；必须是普通对象才收，坏数据静默丢弃 */
export function parseVariables(raw: unknown): { variables?: Record<string, unknown> } {
  if (raw == null) return {}
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { variables: parsed as Record<string, unknown> }
      : {}
  } catch {
    return {}
  }
}

function parseGroup(raw: unknown): { group?: GroupConfig } {
  if (raw == null) return {}
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { group: parsed as GroupConfig } : {}
  } catch {
    return {}
  }
}

export const activeVariant = (turn: ChatTurn): TurnVariant => turn.variants[turn.active] ?? turn.variants[0]

/**
 * 只索引当前激活版本：搜索结果必须能在页面上定位到，
 * 否则用户会点进来找不到命中（旧版本仍保留在数据里，只是不参与检索）。
 */
export const turnTexts = (turn: ChatTurn): { user: string; assistant: string } => {
  const variant = activeVariant(turn)
  return { user: variant.user.content, assistant: variant.assistant?.content ?? '' }
}

export const turnSearchText = (turn: ChatTurn): string => {
  const { user, assistant } = turnTexts(turn)
  return `${user}\n${assistant}`
}

/* ---------------- Web / 预览：localStorage ---------------- */

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value))
}

export function createLocalRepo(): Repo {
  const SESSIONS = 'cl.sessions'
  const TURNS = 'cl.turns'
  const MEMORY = 'cl.memory'
  const SANDBOX_PROJECTS = 'cl.sandbox.projects'
  const SANDBOX_FILES = 'cl.sandbox.files'
  const SANDBOX_KV = 'cl.sandbox.kv'
  const SANDBOX_SNAPSHOTS = 'cl.sandbox.snapshots'

  const allTurns = () => readJson<ChatTurn[]>(TURNS, [])

  /**
   * 写文件 + 自动留一版旧内容。
   * 放在这里而不是各调用方：模型工具、编辑器保存、恢复历史都走同一条路，
   * 谁都不需要记得「写之前先备份」。
   */
  const writeFile = async (projectId: string, path: string, content: string) => {
    const now = Date.now()
    const files = readJson<SandboxFile[]>(SANDBOX_FILES, [])
    const prev = files.find((f) => f.projectId === projectId && f.path === path)
    if (prev && prev.content !== content) {
      const existing = readJson<SandboxSnapshot[]>(SANDBOX_SNAPSHOTS, [])
      // 同一毫秒里写两次时，时间戳会撞车；让 createdAt 单调递增，历史顺序才稳定
      const lastAt = existing.reduce((max, s) => (s.createdAt > max ? s.createdAt : max), 0)
      const snapshot: SandboxSnapshot = {
        id: newId(),
        projectId,
        path,
        content: prev.content,
        createdAt: Math.max(now, lastAt + 1),
      }
      writeJson(SANDBOX_SNAPSHOTS, trimSnapshots([...existing, snapshot]))
    }
    writeJson(SANDBOX_FILES, [...files.filter((f) => !(f.projectId === projectId && f.path === path)), { projectId, path, content, updatedAt: now }])
    writeJson(
      SANDBOX_PROJECTS,
      readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).map((p) => (p.id === projectId ? { ...p, updatedAt: now } : p))
    )
  }

  return {
    async listSessions() {
      return readJson<Session[]>(SESSIONS, []).sort((a, b) => b.updatedAt - a.updatedAt)
    },
    async createSession(title, systemPrompt, packId, settingIds, promptId, recap) {
      const session: Session = {
        id: newId(),
        title,
        updatedAt: Date.now(),
        systemPrompt,
        packId,
        settingIds,
        promptId,
        recap,
      }
      writeJson(SESSIONS, [session, ...readJson<Session[]>(SESSIONS, [])])
      return session
    },
    async setSessionPrompt(id, promptId) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => (s.id === id ? { ...s, promptId } : s))
      )
    },
    async setSessionPack(id, packId) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => (s.id === id ? { ...s, packId } : s))
      )
    },
    async setSessionSandboxMode(id, mode) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => {
          if (s.id !== id) return s
          const next: Session = { ...s }
          if (mode === null) delete next.sandboxMode
          else next.sandboxMode = mode
          return next
        })
      )
    },
    async setSessionSettings(id, settingIds) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => (s.id === id ? { ...s, settingIds } : s))
      )
    },
    async setSessionVariables(id, variables) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => (s.id === id ? { ...s, variables } : s))
      )
    },
    async setSessionGroup(id, group) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) => (s.id === id ? { ...s, group } : s))
      )
    },
    async renameSession(id, title, lock) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).map((s) =>
          s.id === id ? { ...s, title, ...(lock ? { titleLocked: true } : {}), updatedAt: Date.now() } : s
        )
      )
    },
    async deleteSession(id) {
      writeJson(
        SESSIONS,
        readJson<Session[]>(SESSIONS, []).filter((s) => s.id !== id)
      )
      writeJson(
        TURNS,
        allTurns().filter((t) => t.sessionId !== id)
      )
    },
    async listTurns(sessionId) {
      return allTurns()
        .filter((t) => t.sessionId === sessionId)
        .sort((a, b) => a.idx - b.idx)
    },
    async appendTurn(turn) {
      writeJson(TURNS, [...allTurns(), turn])
    },
    async updateTurn(turn) {
      writeJson(
        TURNS,
        allTurns().map((t) => (t.id === turn.id ? turn : t))
      )
    },
    async deleteTurnsFrom(sessionId, fromIdx) {
      writeJson(
        TURNS,
        allTurns().filter((t) => !(t.sessionId === sessionId && t.idx >= fromIdx))
      )
    },
    async listMemory(kind) {
      const all = readJson<MemoryRecord[]>(MEMORY, [])
      return kind ? all.filter((m) => m.kind === kind) : all
    },
    async putMemory(record) {
      const all = readJson<MemoryRecord[]>(MEMORY, []).filter(
        (m) => !(m.kind === record.kind && m.key === record.key)
      )
      writeJson(MEMORY, [...all, record])
    },
    async deleteMemory(kind) {
      if (!kind) {
        writeJson(MEMORY, [])
        return
      }
      writeJson(
        MEMORY,
        readJson<MemoryRecord[]>(MEMORY, []).filter((m) => m.kind !== kind)
      )
    },
    async search(query, limit = 50) {
      const q = query.trim().toLowerCase()
      if (!q) return []
      const sessions = readJson<Session[]>(SESSIONS, [])
      const byId = new Map(sessions.map((s) => [s.id, s]))
      const hits: SearchHit[] = []
      for (const turn of allTurns()) {
        const texts = turnTexts(turn)
        for (const field of ['user', 'assistant'] as const) {
          const text = texts[field]
          if (!text || !text.toLowerCase().includes(q)) continue
          hits.push({
            sessionId: turn.sessionId,
            sessionTitle: byId.get(turn.sessionId)?.title ?? '未命名',
            turnId: turn.id,
            idx: turn.idx,
            text,
            field,
          })
          if (hits.length >= limit) return hits
        }
      }
      return hits
    },
    async clearAll() {
      writeJson(SESSIONS, [])
      writeJson(TURNS, [])
      writeJson(MEMORY, [])
      writeJson(SANDBOX_PROJECTS, [])
      writeJson(SANDBOX_FILES, [])
      writeJson(SANDBOX_KV, [])
      writeJson(SANDBOX_SNAPSHOTS, [])
    },

    /* ---- 沙盒 ---- */
    async listSandboxProjects() {
      return readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).sort((a, b) => b.updatedAt - a.updatedAt)
    },
    async createSandboxProject(name, entry, files) {
      const now = Date.now()
      const project: SandboxProject = { id: newId(), name, entry, createdAt: now, updatedAt: now }
      writeJson(SANDBOX_PROJECTS, [project, ...readJson<SandboxProject[]>(SANDBOX_PROJECTS, [])])
      const seeded: SandboxFile[] = files.map((f) => ({
        projectId: project.id,
        path: f.path,
        content: f.content,
        updatedAt: now,
      }))
      writeJson(SANDBOX_FILES, [...readJson<SandboxFile[]>(SANDBOX_FILES, []), ...seeded])
      return project
    },
    async renameSandboxProject(id, name) {
      writeJson(
        SANDBOX_PROJECTS,
        readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).map((p) =>
          p.id === id ? { ...p, name, updatedAt: Date.now() } : p
        )
      )
    },
    async setSandboxEntry(id, entry) {
      writeJson(
        SANDBOX_PROJECTS,
        readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).map((p) =>
          p.id === id ? { ...p, entry, updatedAt: Date.now() } : p
        )
      )
    },
    async setSandboxModel(id, model) {
      writeJson(
        SANDBOX_PROJECTS,
        readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).map((p) =>
          p.id === id ? { ...p, model: model ?? undefined, updatedAt: Date.now() } : p
        )
      )
    },
    async deleteSandboxProject(id) {
      writeJson(
        SANDBOX_PROJECTS,
        readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).filter((p) => p.id !== id)
      )
      writeJson(
        SANDBOX_FILES,
        readJson<SandboxFile[]>(SANDBOX_FILES, []).filter((f) => f.projectId !== id)
      )
      writeJson(
        SANDBOX_KV,
        readJson<SandboxKvRow[]>(SANDBOX_KV, []).filter((r) => r.projectId !== id)
      )
      writeJson(
        SANDBOX_SNAPSHOTS,
        readJson<SandboxSnapshot[]>(SANDBOX_SNAPSHOTS, []).filter((s) => s.projectId !== id)
      )
    },
    async listSandboxFiles(projectId) {
      return readJson<SandboxFile[]>(SANDBOX_FILES, [])
        .filter((f) => f.projectId === projectId)
        .sort((a, b) => a.path.localeCompare(b.path))
    },
    async countSandboxFiles(projectId) {
      return readJson<SandboxFile[]>(SANDBOX_FILES, []).filter((f) => f.projectId === projectId).length
    },
    putSandboxFile: writeFile,
    async deleteSandboxFile(projectId, path) {
      writeJson(
        SANDBOX_FILES,
        readJson<SandboxFile[]>(SANDBOX_FILES, []).filter((f) => !(f.projectId === projectId && f.path === path))
      )
    },
    async moveSandboxFile(projectId, from, to) {
      const all = readJson<SandboxFile[]>(SANDBOX_FILES, [])
      const source = all.find((f) => f.projectId === projectId && f.path === from)
      if (!source || all.some((f) => f.projectId === projectId && f.path === to)) return false
      const now = Date.now()
      writeJson(
        SANDBOX_FILES,
        all.map((f) => (f === source ? { ...f, path: to, updatedAt: now } : f))
      )
      // 历史跟着文件走，否则移动后「历史」恢复会把文件写回老路径
      writeJson(
        SANDBOX_SNAPSHOTS,
        readJson<SandboxSnapshot[]>(SANDBOX_SNAPSHOTS, []).map((s) =>
          s.projectId === projectId && s.path === from ? { ...s, path: to } : s
        )
      )
      writeJson(
        SANDBOX_PROJECTS,
        readJson<SandboxProject[]>(SANDBOX_PROJECTS, []).map((p) => (p.id === projectId ? { ...p, updatedAt: now } : p))
      )
      return true
    },
    async addSandboxFolder(projectId, path) {
      const all = readJson<SandboxProject[]>(SANDBOX_PROJECTS, [])
      const project = all.find((p) => p.id === projectId)
      if (!project || (project.folders ?? []).includes(path)) return false
      writeJson(
        SANDBOX_PROJECTS,
        all.map((p) =>
          p.id === projectId
            ? { ...p, folders: [...(p.folders ?? []), path], updatedAt: Date.now() }
            : p
        )
      )
      return true
    },
    async removeSandboxFolder(projectId, path) {
      const all = readJson<SandboxProject[]>(SANDBOX_PROJECTS, [])
      const project = all.find((p) => p.id === projectId)
      if (!project || !(project.folders ?? []).includes(path)) return false
      const occupied =
        (project.folders ?? []).some((f) => f.startsWith(path + '/')) ||
        readJson<SandboxFile[]>(SANDBOX_FILES, []).some(
          (f) => f.projectId === projectId && f.path.startsWith(path + '/')
        )
      if (occupied) return false
      writeJson(
        SANDBOX_PROJECTS,
        all.map((p) =>
          p.id === projectId
            ? { ...p, folders: (p.folders ?? []).filter((f) => f !== path), updatedAt: Date.now() }
            : p
        )
      )
      return true
    },
    async getSandboxKv(projectId, key) {
      const row = readJson<SandboxKvRow[]>(SANDBOX_KV, []).find((r) => r.projectId === projectId && r.key === key)
      return row ? row.value : null
    },
    async putSandboxKv(projectId, key, value) {
      const all = readJson<SandboxKvRow[]>(SANDBOX_KV, []).filter(
        (r) => !(r.projectId === projectId && r.key === key)
      )
      writeJson(SANDBOX_KV, [...all, { projectId, key, value }])
    },
    async deleteSandboxKv(projectId, key) {
      writeJson(
        SANDBOX_KV,
        readJson<SandboxKvRow[]>(SANDBOX_KV, []).filter((r) => !(r.projectId === projectId && r.key === key))
      )
    },
    async listSandboxSnapshots(projectId, path) {
      return readJson<SandboxSnapshot[]>(SANDBOX_SNAPSHOTS, [])
        .filter((s) => s.projectId === projectId && (!path || s.path === path))
        .sort((a, b) => b.createdAt - a.createdAt)
    },
    async restoreSandboxSnapshot(projectId, snapshotId) {
      const snapshot = readJson<SandboxSnapshot[]>(SANDBOX_SNAPSHOTS, []).find(
        (s) => s.id === snapshotId && s.projectId === projectId
      )
      if (!snapshot) return false
      writeFile(projectId, snapshot.path, snapshot.content)
      return true
    },
  }
}

/* ---------------- 原生：SQLite ---------------- */

const DDL = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  system_prompt TEXT,
  pack_id TEXT,
  character_id TEXT,
  setting_ids TEXT,
  prompt_id TEXT,
  recap TEXT,
  title_locked INTEGER,
  variables TEXT,
  group_config TEXT,
  sandbox_mode TEXT
);
CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  variants TEXT NOT NULL,
  active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  search_text TEXT NOT NULL DEFAULT '',
  user_text TEXT NOT NULL DEFAULT '',
  assistant_text TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_turns_session ON turns (session_id, idx);
CREATE TABLE IF NOT EXISTS memory (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, key)
);
CREATE TABLE IF NOT EXISTS sandbox_projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  entry TEXT NOT NULL,
  model TEXT,
  folders TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sandbox_files (
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE INDEX IF NOT EXISTS idx_sandbox_files_project ON sandbox_files (project_id);
CREATE TABLE IF NOT EXISTS sandbox_kv (
  project_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (project_id, key)
);
CREATE TABLE IF NOT EXISTS sandbox_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sandbox_snapshots_file ON sandbox_snapshots (project_id, path, created_at);
`

export async function createSqliteRepo(): Promise<Repo> {
  const { CapacitorSQLite, SQLiteConnection } = await import('@capacitor-community/sqlite')
  const connection = new SQLiteConnection(CapacitorSQLite)
  const db = await connection.createConnection('chatlite2', false, 'no-encryption', 1, false)
  await db.open()
  await db.execute(DDL)
  // 老库补列（幂等）
  await db.execute('ALTER TABLE sandbox_projects ADD COLUMN model TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sandbox_projects ADD COLUMN folders TEXT').catch(() => undefined)
  await db.execute("ALTER TABLE turns ADD COLUMN user_text TEXT NOT NULL DEFAULT ''").catch(() => undefined)
  await db.execute("ALTER TABLE turns ADD COLUMN assistant_text TEXT NOT NULL DEFAULT ''").catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN pack_id TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN character_id TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN setting_ids TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN prompt_id TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN recap TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN sandbox_mode TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN title_locked INTEGER').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN variables TEXT').catch(() => undefined)
  await db.execute('ALTER TABLE sessions ADD COLUMN group_config TEXT').catch(() => undefined)

  const rowToTurn = (row: Record<string, unknown>): ChatTurn => ({
    id: String(row.id),
    sessionId: String(row.session_id),
    idx: Number(row.idx),
    variants: JSON.parse(String(row.variants)) as TurnVariant[],
    active: Number(row.active),
    createdAt: Number(row.created_at),
  })

  /** 写文件 + 自动留一版旧内容；put 与 restore 共用同一条路 */
  const writeFile = async (projectId: string, path: string, content: string) => {
    const now = Date.now()
    const prevRes = await db.query('SELECT content FROM sandbox_files WHERE project_id = ? AND path = ?', [
      projectId,
      path,
    ])
    const prev = (prevRes.values ?? [])[0] as Record<string, unknown> | undefined
    if (prev && String(prev.content) !== content) {
      // 同一毫秒里连着写时时间戳会撞车，让它单调递增，列表顺序才稳定
      const lastRes = await db.query(
        'SELECT IFNULL(MAX(created_at), 0) AS last FROM sandbox_snapshots WHERE project_id = ? AND path = ?',
        [projectId, path]
      )
      const lastAt = Number((lastRes.values ?? [])[0]?.last ?? 0)
      const createdAt = Math.max(now, lastAt + 1)
      await db.run(
        'INSERT INTO sandbox_snapshots (id, project_id, path, content, created_at) VALUES (?, ?, ?, ?, ?)',
        [newId(), projectId, path, String(prev.content), createdAt]
      )
      const countRes = await db.query(
        'SELECT COUNT(*) AS n FROM sandbox_snapshots WHERE project_id = ? AND path = ?',
        [projectId, path]
      )
      const total = Number((countRes.values ?? [])[0]?.n ?? 0)
      if (total > SNAPSHOTS_PER_FILE) {
        await db.run(
          'DELETE FROM sandbox_snapshots WHERE id IN (SELECT id FROM sandbox_snapshots WHERE project_id = ? AND path = ? ORDER BY created_at ASC LIMIT ?)',
          [projectId, path, total - SNAPSHOTS_PER_FILE]
        )
      }
    }
    await db.run('INSERT OR REPLACE INTO sandbox_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)', [
      projectId,
      path,
      content,
      now,
    ])
    await db.run('UPDATE sandbox_projects SET updated_at = ? WHERE id = ?', [now, projectId])
  }

  return {
    async listSessions() {
      const res = await db.query(
        'SELECT id, title, updated_at, system_prompt, pack_id, character_id, setting_ids, prompt_id, recap, title_locked, variables, group_config, sandbox_mode FROM sessions ORDER BY updated_at DESC'
      )
      return (res.values ?? []).map((row: Record<string, unknown>) => ({
        id: String(row.id),
        title: String(row.title),
        updatedAt: Number(row.updated_at),
        systemPrompt: row.system_prompt == null ? undefined : String(row.system_prompt),
        packId: row.pack_id == null ? undefined : String(row.pack_id),
        characterId: row.character_id == null ? undefined : String(row.character_id),
        settingIds: parseIds(row.setting_ids),
        promptId: row.prompt_id == null ? undefined : String(row.prompt_id),
        recap: row.recap == null ? undefined : String(row.recap),
        ...(Number(row.title_locked) === 1 ? { titleLocked: true } : {}),
        ...parseVariables(row.variables),
        ...parseGroup(row.group_config),
        // 只认三个合法值；老库或手改出来的脏值一律当没设，回到「跟随全局」
        ...(row.sandbox_mode === 'project' || row.sandbox_mode === 'free' || row.sandbox_mode === 'off'
          ? { sandboxMode: row.sandbox_mode as SandboxMode }
          : {}),
      }))
    },
    async createSession(title, systemPrompt, packId, settingIds, promptId, recap) {
      const session: Session = { id: newId(), title, updatedAt: Date.now(), systemPrompt, packId, settingIds, promptId, recap }
      await db.run(
        'INSERT INTO sessions (id, title, updated_at, system_prompt, pack_id, setting_ids, prompt_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          session.id,
          session.title,
          session.updatedAt,
          session.systemPrompt ?? null,
          session.packId ?? null,
          settingIds && settingIds.length > 0 ? JSON.stringify(settingIds) : null,
          session.promptId ?? null,
        ]
      )
      return session
    },
    async setSessionPrompt(id, promptId) {
      await db.run('UPDATE sessions SET prompt_id = ? WHERE id = ?', [promptId ?? null, id])
    },
    async setSessionPack(id, packId) {
      await db.run('UPDATE sessions SET pack_id = ? WHERE id = ?', [packId, id])
    },
    async setSessionSandboxMode(id, mode) {
      await db.run('UPDATE sessions SET sandbox_mode = ? WHERE id = ?', [mode, id])
    },
    async setSessionSettings(id, settingIds) {
      await db.run('UPDATE sessions SET setting_ids = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(settingIds.length > 0 ? settingIds : []),
        Date.now(),
        id,
      ])
    },
    async setSessionVariables(id, variables) {
      await db.run('UPDATE sessions SET variables = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(variables ?? {}),
        Date.now(),
        id,
      ])
    },
    async setSessionGroup(id, group) {
      await db.run('UPDATE sessions SET group_config = ?, updated_at = ? WHERE id = ?', [
        group ? JSON.stringify(group) : null,
        Date.now(),
        id,
      ])
    },
    async renameSession(id, title, lock) {
      await db.run(
        lock
          ? 'UPDATE sessions SET title = ?, title_locked = 1, updated_at = ? WHERE id = ?'
          : 'UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?',
        [title, Date.now(), id]
      )
    },
    async deleteSession(id) {
      await db.run('DELETE FROM turns WHERE session_id = ?', [id])
      await db.run('DELETE FROM sessions WHERE id = ?', [id])
    },
    async listTurns(sessionId) {
      const res = await db.query('SELECT * FROM turns WHERE session_id = ? ORDER BY idx ASC', [sessionId])
      return (res.values ?? []).map(rowToTurn)
    },
    async appendTurn(turn) {
      const texts = turnTexts(turn)
      await db.run(
        'INSERT INTO turns (id, session_id, idx, variants, active, created_at, search_text, user_text, assistant_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          turn.id,
          turn.sessionId,
          turn.idx,
          JSON.stringify(turn.variants),
          turn.active,
          turn.createdAt,
          turnSearchText(turn),
          texts.user,
          texts.assistant,
        ]
      )
    },
    async updateTurn(turn) {
      const texts = turnTexts(turn)
      await db.run(
        'UPDATE turns SET variants = ?, active = ?, search_text = ?, user_text = ?, assistant_text = ? WHERE id = ?',
        [JSON.stringify(turn.variants), turn.active, turnSearchText(turn), texts.user, texts.assistant, turn.id]
      )
    },
    async deleteTurnsFrom(sessionId, fromIdx) {
      await db.run('DELETE FROM turns WHERE session_id = ? AND idx >= ?', [sessionId, fromIdx])
    },
    async search(query, limit = 50) {
      const q = query.trim()
      if (!q) return []
      const escaped = q.replace(/[%_\\]/g, (m) => `\\${m}`)
      const like = `%${escaped}%`
      const res = await db.query(
        `SELECT t.id, t.session_id, t.idx, t.user_text, t.assistant_text, s.title
         FROM turns t LEFT JOIN sessions s ON s.id = t.session_id
         WHERE t.user_text LIKE ? ESCAPE '\\' OR t.assistant_text LIKE ? ESCAPE '\\'
         ORDER BY t.created_at DESC LIMIT ?`,
        [like, like, limit]
      )
      const needle = q.toLowerCase()
      const hits: SearchHit[] = []
      for (const row of (res.values ?? []) as Array<Record<string, unknown>>) {
        const sessionTitle = row.title == null ? '未命名' : String(row.title)
        for (const field of ['user', 'assistant'] as const) {
          const text = String(row[field === 'user' ? 'user_text' : 'assistant_text'] ?? '')
          if (!text.toLowerCase().includes(needle)) continue
          hits.push({
            turnId: String(row.id),
            sessionId: String(row.session_id),
            idx: Number(row.idx),
            sessionTitle,
            text,
            field,
          })
        }
      }
      return hits
    },
    async listMemory(kind) {
      const res = kind
        ? await db.query('SELECT kind, key, body, updated_at FROM memory WHERE kind = ? ORDER BY updated_at', [kind])
        : await db.query('SELECT kind, key, body, updated_at FROM memory ORDER BY updated_at')
      return (res.values ?? []).map((row: Record<string, unknown>) => ({
        kind: String(row.kind) as MemoryKind,
        key: String(row.key),
        body: String(row.body),
        updatedAt: Number(row.updated_at),
      }))
    },
    async putMemory(record) {
      await db.run(
        'INSERT OR REPLACE INTO memory (kind, key, body, updated_at) VALUES (?, ?, ?, ?)',
        [record.kind, record.key, record.body, record.updatedAt]
      )
    },
    async deleteMemory(kind) {
      if (!kind) {
        await db.run('DELETE FROM memory')
        return
      }
      await db.run('DELETE FROM memory WHERE kind = ?', [kind])
    },
    /* ---- 沙盒 ---- */
    async listSandboxProjects() {
      const res = await db.query(
        'SELECT id, name, entry, model, folders, created_at, updated_at FROM sandbox_projects ORDER BY updated_at DESC'
      )
      return (res.values ?? []).map((row: Record<string, unknown>) => {
        let model: SandboxProject['model']
        if (row.model) {
          try {
            model = JSON.parse(String(row.model)) as SandboxProject['model']
          } catch {
            model = undefined
          }
        }
        return {
          id: String(row.id),
          name: String(row.name),
          entry: String(row.entry),
          model,
          createdAt: Number(row.created_at),
          updatedAt: Number(row.updated_at),
        }
      })
    },
    async createSandboxProject(name, entry, files) {
      const now = Date.now()
      const project: SandboxProject = { id: newId(), name, entry, createdAt: now, updatedAt: now }
      await db.run('INSERT INTO sandbox_projects (id, name, entry, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [
        project.id,
        project.name,
        project.entry,
        now,
        now,
      ])
      for (const file of files) {
        await db.run(
          'INSERT OR REPLACE INTO sandbox_files (project_id, path, content, updated_at) VALUES (?, ?, ?, ?)',
          [project.id, file.path, file.content, now]
        )
      }
      return project
    },
    async renameSandboxProject(id, name) {
      await db.run('UPDATE sandbox_projects SET name = ?, updated_at = ? WHERE id = ?', [name, Date.now(), id])
    },
    async setSandboxEntry(id, entry) {
      await db.run('UPDATE sandbox_projects SET entry = ?, updated_at = ? WHERE id = ?', [entry, Date.now(), id])
    },
    async setSandboxModel(id, model) {
      await db.run('UPDATE sandbox_projects SET model = ?, updated_at = ? WHERE id = ?', [
        model ? JSON.stringify(model) : null,
        Date.now(),
        id,
      ])
    },
    async deleteSandboxProject(id) {
      await db.run('DELETE FROM sandbox_files WHERE project_id = ?', [id])
      await db.run('DELETE FROM sandbox_kv WHERE project_id = ?', [id])
      await db.run('DELETE FROM sandbox_snapshots WHERE project_id = ?', [id])
      await db.run('DELETE FROM sandbox_projects WHERE id = ?', [id])
    },
    async listSandboxFiles(projectId) {
      const res = await db.query(
        'SELECT project_id, path, content, updated_at FROM sandbox_files WHERE project_id = ? ORDER BY path',
        [projectId]
      )
      return (res.values ?? []).map((row: Record<string, unknown>) => ({
        projectId: String(row.project_id),
        path: String(row.path),
        content: String(row.content),
        updatedAt: Number(row.updated_at),
      }))
    },
    async countSandboxFiles(projectId) {
      const res = await db.query('SELECT COUNT(*) AS n FROM sandbox_files WHERE project_id = ?', [projectId])
      return Number((res.values ?? [])[0]?.n ?? 0)
    },
    putSandboxFile: writeFile,
    async deleteSandboxFile(projectId, path) {
      await db.run('DELETE FROM sandbox_files WHERE project_id = ? AND path = ?', [projectId, path])
    },
    async moveSandboxFile(projectId, from, to) {
      const source = await db.query('SELECT 1 FROM sandbox_files WHERE project_id = ? AND path = ?', [projectId, from])
      if (!(source.values ?? []).length) return false
      const dup = await db.query('SELECT 1 FROM sandbox_files WHERE project_id = ? AND path = ?', [projectId, to])
      if ((dup.values ?? []).length) return false
      const now = Date.now()
      await db.run(
        'UPDATE sandbox_files SET path = ?, updated_at = ? WHERE project_id = ? AND path = ?',
        [to, now, projectId, from]
      )
      await db.run('UPDATE sandbox_snapshots SET path = ? WHERE project_id = ? AND path = ?', [to, projectId, from])
      await db.run('UPDATE sandbox_projects SET updated_at = ? WHERE id = ?', [now, projectId])
      return true
    },
    async listSandboxSnapshots(projectId, path) {
      const res = path
        ? await db.query(
            'SELECT id, project_id, path, content, created_at FROM sandbox_snapshots WHERE project_id = ? AND path = ? ORDER BY created_at DESC',
            [projectId, path]
          )
        : await db.query(
            'SELECT id, project_id, path, content, created_at FROM sandbox_snapshots WHERE project_id = ? ORDER BY created_at DESC',
            [projectId]
          )
      return (res.values ?? []).map((row: Record<string, unknown>) => ({
        id: String(row.id),
        projectId: String(row.project_id),
        path: String(row.path),
        content: String(row.content),
        createdAt: Number(row.created_at),
      }))
    },
    async restoreSandboxSnapshot(projectId, snapshotId) {
      const res = await db.query(
        'SELECT path, content FROM sandbox_snapshots WHERE id = ? AND project_id = ?',
        [snapshotId, projectId]
      )
      const row = (res.values ?? [])[0] as Record<string, unknown> | undefined
      if (!row) return false
      await writeFile(projectId, String(row.path), String(row.content))
      return true
    },
    async addSandboxFolder(projectId, path) {
      const res = await db.query('SELECT folders FROM sandbox_projects WHERE id = ?', [projectId])
      const row = (res.values ?? [])[0] as Record<string, unknown> | undefined
      if (!row) return false
      let folders: string[] = []
      try {
        folders = row.folders ? (JSON.parse(String(row.folders)) as string[]) : []
      } catch {
        folders = []
      }
      if (folders.includes(path)) return false
      await db.run('UPDATE sandbox_projects SET folders = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify([...folders, path]),
        Date.now(),
        projectId,
      ])
      return true
    },
    async removeSandboxFolder(projectId, path) {
      const res = await db.query('SELECT folders FROM sandbox_projects WHERE id = ?', [projectId])
      const row = (res.values ?? [])[0] as Record<string, unknown> | undefined
      let folders: string[] = []
      try {
        folders = row?.folders ? (JSON.parse(String(row.folders)) as string[]) : []
      } catch {
        folders = []
      }
      if (!folders.includes(path)) return false
      const nested = folders.some((f) => f.startsWith(path + '/'))
      const files = await db.query(
        'SELECT 1 FROM sandbox_files WHERE project_id = ? AND path LIKE ? LIMIT 1',
        [projectId, path + '/%']
      )
      if (nested || (files.values ?? []).length) return false
      await db.run('UPDATE sandbox_projects SET folders = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify(folders.filter((f) => f !== path)),
        Date.now(),
        projectId,
      ])
      return true
    },
    async getSandboxKv(projectId, key) {
      const res = await db.query('SELECT value FROM sandbox_kv WHERE project_id = ? AND key = ?', [projectId, key])
      const row = (res.values ?? [])[0] as Record<string, unknown> | undefined
      return row ? String(row.value) : null
    },
    async putSandboxKv(projectId, key, value) {
      await db.run('INSERT OR REPLACE INTO sandbox_kv (project_id, key, value) VALUES (?, ?, ?)', [
        projectId,
        key,
        value,
      ])
    },
    async deleteSandboxKv(projectId, key) {
      await db.run('DELETE FROM sandbox_kv WHERE project_id = ? AND key = ?', [projectId, key])
    },
    async clearAll() {
      await db.run('DELETE FROM turns')
      await db.run('DELETE FROM sessions')
      await db.run('DELETE FROM memory')
      await db.run('DELETE FROM sandbox_files')
      await db.run('DELETE FROM sandbox_kv')
      await db.run('DELETE FROM sandbox_snapshots')
      await db.run('DELETE FROM sandbox_projects')
    },
  }
}
