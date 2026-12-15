import type { WireTool } from './protocol'
import type { Repo } from '@/db'
import { getRepo } from '@/db/runtime'
import { formatBytes, normalizePath } from './sandbox'

/**
 * 创造模式开放给模型的五个文件工具。
 *
 * 约束都写在返回文本里：模型看不到「报错栈」，只能读一句人话然后自己改。
 * 所以这里的每一条失败都必须是「为什么 + 下一步怎么做」，不能只说"失败"。
 */

/** 单个文件上限：约 12 万字符，HTML 玩具足够；再大预览也会卡 */
const MAX_FILE_CHARS = 120_000
/** 一次 read 最多给多少：再多就把上下文吃掉一半 */
const READ_LIMIT = 60_000
/** 整个项目上限 */
const MAX_PROJECT_CHARS = 1_000_000

export const SANDBOX_TOOLS: WireTool[] = [
  {
    name: 'sandbox_list',
    description:
      '列出作品的文件（路径、大小、哪个是入口页）。自由模式下不填 project 就列出全部作品，先看有哪些再决定改谁。不确定文件叫什么时候先调这个，不要猜。',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '作品名（自由模式下用；不填就是当前作品）' },
      },
      required: [],
    },
  },
  {
    name: 'sandbox_read',
    description:
      '读一个文件的完整内容。改动之前先读，否则 patch 找不到原文。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '项目内路径，例如 index.html 或 css/main.css' },
        project: { type: 'string', description: '作品名（自由模式下用；不填就是当前作品）' },
      },
      required: ['path'],
    },
  },
  {
    name: 'sandbox_write',
    description:
      '新建文件或整体覆盖一个文件。只在新建、或大改（超过一半内容要动）时用；改几行请用 sandbox_patch，整文件重抄又慢又容易抄丢。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '项目内路径，不能以 / 开头，不能有 ..' },
        content: { type: 'string', description: '完整文件内容' },
        project: { type: 'string', description: '作品名（自由模式下用；不填就是当前作品）' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'sandbox_patch',
    description:
      '把文件里的一段原文替换成新内容。old 必须和文件里的原文逐字一致（包括缩进和换行），且在文件里只出现一次。局部改动一律用它。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要改的文件路径' },
        old: { type: 'string', description: '要被替换的原文，逐字一致，只出现一次' },
        new: { type: 'string', description: '替换成的内容；留空表示删掉这一段' },
        project: { type: 'string', description: '作品名（自由模式下用；不填就是当前作品）' },
      },
      required: ['path', 'old'],
    },
  },
  {
    name: 'sandbox_delete',
    description: '删掉一个文件。删入口页会让预览变成提示页，非必要不要删。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '要删的文件路径' },
        project: { type: 'string', description: '作品名（自由模式下用；不填就是当前作品）' },
      },
      required: ['path'],
    },
  },
]

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function pathArg(raw: unknown): { path: string | null; error?: string } {
  const input = text(raw).trim()
  if (!input) return { path: null, error: '缺少 path。' }
  const path = normalizePath(input)
  if (!path) {
    return {
      path: null,
      error: `路径「${input}」不合法：不能以 / 开头、不能有 ..、最多 6 层、不能带协议。`,
    }
  }
  return { path }
}

/** 工具只碰这几个方法；自检时可以直接注入一个 local repo，不用启动整个运行时 */
export type SandboxRepo = Pick<
  Repo,
  'listSandboxProjects' | 'listSandboxFiles' | 'putSandboxFile' | 'deleteSandboxFile' | 'createSandboxProject'
>

/**
 * 新建作品。单独一个工具、且不要求已有 projectId——
 * 「先让用户去建个作品」这一步本来就不该存在：他说要做番茄钟，就直接建一个番茄钟。
 */
export const SANDBOX_CREATE_TOOL: WireTool = {
  name: 'sandbox_create',
  description:
    '新建一个作品并设为当前作品。用户说要做某个东西、但还没有作品时用它：名字取他要做的东西（比如「番茄钟」「单词卡」）。创建后项目是空的，紧接着用 sandbox_write 写入口页。',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: '作品名，短一点，2–8 个字' },
      entry: { type: 'string', description: '入口文件，默认 index.html' },
    },
    required: ['name'],
  },
}

/** 建作品；调用方拿到 id 后要把它设为当前作用域 */
export async function createSandboxViaTool(
  argsJson: string,
  injected?: SandboxRepo
): Promise<{ id: string; name: string; text: string }> {
  const db = injected ?? getRepo()
  const args = parseArgs(argsJson)
  const name = text(args.name).trim().slice(0, 24) || '新作品'
  const entry = pathArg(args.entry ?? 'index.html').path ?? 'index.html'
  const project = await db.createSandboxProject(name, entry, [])
  return {
    id: project.id,
    name,
    text: `已新建作品「${name}」（入口 ${entry}），它就是当前作品。项目现在是空的：用 sandbox_write 写 ${entry}，需要的话再补 css / js。`,
  }
}

/**
 * 执行一次沙盒工具调用。projectId 是「当前作品」——没有打开作品时工具根本不会挂给模型，
 * 但这里仍兜一层，避免直接调用时炸出栈错误。
 */
export async function runSandboxTool(
  tool: string,
  argsJson: string,
  projectId: string | null,
  injected?: SandboxRepo,
  opts?: { multi?: boolean }
): Promise<string> {
  const db = injected ?? getRepo()
  const args = parseArgs(argsJson)
  const projects = await db.listSandboxProjects()
  const multi = Boolean(opts?.multi)
  const wantedProject = text(args.project).trim()

  let project = projectId ? projects.find((p) => p.id === projectId) : undefined
  // 自由模式：模型自己点名。项目内模式就算传了 project 也不认——作用域在挂工具那一刻就定了
  if (multi && wantedProject) {
    const found = projects.filter((p) => p.name === wantedProject).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (!found) {
      const names = projects.map((p) => p.name).join('、')
      return `没有叫「${wantedProject}」的作品。现在有：${names || '（空）'}。名字按原样写，别自己编。`
    }
    project = found
  }

  // 自由模式下列全部作品：先让模型知道有哪些，再决定改谁。
  // 注意这里不看 projectId——自由模式下它仍然指向上次打开的作品，拿它做条件会退化成项目内
  if (multi && !wantedProject && tool === 'sandbox_list') {
    if (projects.length === 0) return '现在还没有作品。用 sandbox_create 建一个。'
    const lines = projects
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((p) => `- ${p.name} · 入口 ${p.entry}`)
    return `全部 ${projects.length} 个作品：\n${lines.join('\n')}\n要看某个作品的文件，在 project 里写它的名字再调一次。`
  }

  if (!project) {
    if (multi) {
      const names = projects.map((p) => p.name).join('、')
      return `要改哪个作品？在 project 里写作品名。现在有：${names || '（空）'}。`
    }
    if (!projectId) return '现在没有打开的作品。先在侧边栏「沙盒」里点开一个，或让用户新建一个。'
    return '这个作品已经不在了（可能被删掉了）。让用户回沙盒里重新选一个。'
  }
  const files = await db.listSandboxFiles(project.id)
  const total = files.reduce((sum, f) => sum + f.content.length, 0)

  if (tool === 'sandbox_list') {
    if (files.length === 0) return `作品「${project.name}」还没有文件。用 sandbox_write 先写一个 index.html。`
    const lines = files.map(
      (f) => `- ${f.path}${f.path === project.entry ? '（入口页）' : ''} · ${formatBytes(f.content.length)}`
    )
    return `作品「${project.name}」，入口 ${project.entry}，共 ${files.length} 个文件：\n${lines.join('\n')}`
  }

  const wanted = pathArg(args.path)
  if (!wanted.path) return wanted.error ?? '缺少 path。'
  const path = wanted.path
  const file = files.find((f) => f.path === path)

  if (tool === 'sandbox_read') {
    if (!file) {
      const names = files.map((f) => f.path).join('、')
      return `没有 ${path}。现有文件：${names || '（空）'}`
    }
    if (file.content.length === 0) return `${path} 是空文件。`
    if (file.content.length > READ_LIMIT) {
      return `${path} 有 ${formatBytes(file.content.length)}，太长，只给前 ${READ_LIMIT} 字符：\n\n${file.content.slice(0, READ_LIMIT)}`
    }
    return file.content
  }

  if (tool === 'sandbox_write') {
    const content = text(args.content)
    if (!content.trim()) return 'content 是空的。要清空文件请给一个空字符串以外的做法，或说明原因。'
    if (content.length > MAX_FILE_CHARS) {
      return `内容太大（${formatBytes(content.length)}），单文件上限 ${formatBytes(MAX_FILE_CHARS)}。把文件拆开，或压缩写法。`
    }
    if (total - (file?.content.length ?? 0) + content.length > MAX_PROJECT_CHARS) {
      return `项目总量会超过 ${formatBytes(MAX_PROJECT_CHARS)}，先删掉不用的文件或精简内容。`
    }
    await db.putSandboxFile(project.id, path, content)
    return `${file ? '已覆盖' : '已新建'} ${path}（${formatBytes(content.length)}）${path === project.entry ? '，预览已刷新' : ''}`
  }

  if (tool === 'sandbox_patch') {
    if (!file) {
      const names = files.map((f) => f.path).join('、')
      return `没有 ${path}，改不了。现有文件：${names || '（空）'}。新建请用 sandbox_write。`
    }
    const oldText = text(args.old)
    const newText = text(args.new)
    if (!oldText) return 'old 不能为空。把要被替换的那段原文原样贴进来。'
    const count = file.content.split(oldText).length - 1
    if (count === 0) {
      return `没在 ${path} 里找到这段原文。old 必须和文件内容逐字一致（包括缩进、换行、引号）。先用 sandbox_read 看一眼再改；如果文件里确实没有，就用 sandbox_write 重写这一段所在的文件。`
    }
    if (count > 1) {
      return `这段原文在 ${path} 里出现了 ${count} 次。把 old 写长一点，只包住你要改的那一处（带上前后各一行最稳）。`
    }
    const updated = file.content.replace(oldText, newText)
    if (updated.length > MAX_FILE_CHARS) {
      return `改完会超过单文件上限 ${formatBytes(MAX_FILE_CHARS)}，先精简内容。`
    }
    await db.putSandboxFile(project.id, path, updated)
    return `已替换 ${path} 里的一处（现在是 ${formatBytes(updated.length)}）${path === project.entry ? '，预览已刷新' : ''}`
  }

  if (tool === 'sandbox_delete') {
    if (!file) return `没有 ${path}，不用删。`
    await db.deleteSandboxFile(project.id, path)
    if (path === project.entry) {
      return `已删除 ${path}。它是入口页，预览现在会显示提示页——要恢复就用 sandbox_write 重新写一个 ${project.entry}。`
    }
    return `已删除 ${path}。`
  }

  return `不认识的沙盒工具：${tool}`
}

/**
 * 创造模式但还没打开作品时给模型的说明。
 *
 * 没有这段，模型会以为自己在普通聊天里，把整个 HTML 贴出来（27k 字符的那种），
 * 用户拿到的是一屏代码而不是能跑的东西——第一次实测就是这么翻车的。
 */
export const SANDBOX_NO_PROJECT_BRIEF = [
  '【创造模式】现在还没有作品，你改不了任何文件。',
  '用户说要做东西时，先调 sandbox_create 建一个作品（名字取他要做的东西，比如「番茄钟」），然后立刻 sandbox_write 写入口页。',
  '整页 HTML / CSS / JS 都写进文件里，不要贴在聊天里——贴在聊天里用户拿不到能跑的东西，也改不了。',
  '如果用户只是在问问题、没要做东西，正常回答即可。',
].join('\n')

/** 给系统提示词用的作品摘要：模型每轮都知道自己在改哪个项目、有哪些文件 */export function sandboxBrief(projectName: string, entry: string, files: Array<{ path: string; content: string }>): string {
  const total = files.reduce((sum, f) => sum + f.content.length, 0)
  const list =
    files.length > 0
      ? files
          .map((f) => `  ${f.path}${f.path === entry ? '（入口页）' : ''} · ${formatBytes(f.content.length)}`)
          .join('\n')
      : '  （还没有文件）'
  return [
    `【当前作品】${projectName}`,
    `入口：${entry} · ${files.length} 个文件 · ${formatBytes(total)}`,
    list,
    '',
    '你能用 sandbox_list / sandbox_read / sandbox_write / sandbox_patch / sandbox_delete 直接改这些文件，',
    '用户在看实时预览：改完就会生效，不用让用户手动复制。',
    '规则：',
    '- 改动前先 sandbox_read；局部改动用 sandbox_patch（old 必须逐字一致），只有新建或大改才用 sandbox_write。',
    '- 想让用户直接打开某个作品，写 [打开：作品名](sandbox://作品名)，会渲染成一张可点的入口卡片；作品名里有空格就别硬写，直接说名字。',
    '- 页面里可以用 window.cl.ai(消息, {system, temperature, onDelta}) 调模型，window.cl.store.get/set 存小状态（记分、待办、上次设置；对象直接存，会自动序列化）。这两个能力由 App 提供，不需要 Key，也不要自己写地址。',
    '- 作品要发图片给模型看：content 写成内容片段数组，例如 [{role:"user",content:[{type:"text",text:"这是哪"},{type:"image_url",image_url:{url:"data:image/jpeg;base64,..."}}]}]；单张 ≤2MB、一次最多 4 张、总量 ≤6MB；写了 https 地址要用户在沙盒设置里打开「允许作品发网络图片」才生效。能不能看懂图由所选模型决定，别替用户承诺。',
    '- 需要把东西留成文件（用户能看见、能删）就用 window.cl.fs.write(path, content)（字符串/对象自动转 JSON/Blob、ArrayBuffer、Uint8Array 都收；二进制写到 img/a.png 这类图片、字体、音视频路径），window.cl.fs.remove(path) 删掉，window.cl.fs.list(prefix) 列出某个前缀下的文件，window.cl.fs.read(path) 读回内容，window.cl.fs.readDataUrl(path) 读成 img.src 能直接用的 data URL。它只收数据文件：.html / .css / .js 会被拒（别让作品改自己的代码）。',
    '- 用户可能手动往项目里传了图片或素材（头像、背景、音效）。用 sandbox_list 看实际有哪些文件，不要猜文件名；引用项目内文件用相对路径，比如 avatar.png。',
    '- 这是一个手机上的小工具，别依赖键盘悬停；cmd/ctrl 类快捷键要么不做，要么有按钮替代。',
    '- 不要用 alert / confirm / prompt（沙盒里不可靠），用页面内的提示。',
    '- 单文件别超过 10 万字符；需要图表就用 SVG 或 Canvas 手写，不要为了一个图表引几 MB 的库。',
  ].join('\n')
}

/**
 * 自由模式的摘要：只列有哪些作品，不列文件。
 * 跨作品时把每个项目的文件都堆进来会立刻吃掉半屏上下文，而模型真正需要的第一件事
 * 只是「有哪些作品、叫什么名字」——具体文件它自己会 sandbox_list。
 */
export function sandboxFreeBrief(projects: Array<{ name: string; entry: string; updatedAt: number }>): string {
  const sorted = projects.slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const shown = sorted.slice(0, 20)
  const list = shown.length > 0 ? shown.map((p) => `  ${p.name} · 入口 ${p.entry}`).join('\n') : '  （还没有作品）'
  return [
    '【自由模式】这个会话的沙盒工具可以改任何作品，不受当前作品限制。',
    projects.length > 20 ? `现有作品 ${projects.length} 个，这里列最近编辑的 20 个：` : `现有作品 ${projects.length} 个：`,
    list,
    '',
    '规矩：',
    '- 改之前先 sandbox_list（不填 project 就是列全部作品），确认名字后再用 project 点名。名字照抄，别自己编。',
    '- 用户说「改番茄钟」就把 project 写成「番茄钟」；说「新建一个」先用 sandbox_create。',
    '- 动别的作品之前先确认用户说的就是它；删除尤其要确认。',
    '- 写文件的规矩不变：先 read 再 patch，大改才 write。',
  ].join('\n')
}
