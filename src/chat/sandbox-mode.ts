import type { SandboxMode, Session } from '@/db'

/**
 * 这条会话的创造模式权限。
 *
 * 三级回退：会话显式设置 → 全局默认（起始页还没建会话时用这个）→ 跟随开关。
 * 会话优先是为了「同一份全局配置，每条会话各自不同」；全局兜底是为了
 * 在起始页点按钮那一刻还没会话可写时，按钮也得有反应。
 *
 * 纯函数，selfcheck 直接跑。
 */
export function resolveSandboxMode(
  session: Pick<Session, 'sandboxMode'> | null | undefined,
  globalOn: boolean,
  globalMode?: SandboxMode
): SandboxMode {
  const own = session?.sandboxMode
  if (own === 'project' || own === 'free' || own === 'off') return own
  if (globalOn && (globalMode === 'project' || globalMode === 'free')) return globalMode
  return globalOn ? 'project' : 'off'
}

/** 这个模式下要不要给模型挂沙盒工具 */
export function sandboxEnabled(mode: SandboxMode): boolean {
  return mode === 'project' || mode === 'free'
}

/** 这个模式下工具能不能跨作品（自由模式） */
export function sandboxMulti(mode: SandboxMode): boolean {
  return mode === 'free'
}
