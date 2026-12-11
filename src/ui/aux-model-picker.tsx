import { useEffect, useMemo, useRef, useState } from 'react'
import type { AuxiliaryModel, ChatConfig } from '@/chat/client'
import { fetchModels, loadCachedModels, type ModelInfo } from '@/chat/models'
import { resolveProtocol } from '@/chat/protocol'
import { listProviders, keyForProvider } from '@/chat/credentials'

const field = 'w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm outline-none focus:border-neutral-400'

/**
 * 某个服务商的模型列表：先吃缓存，没有就现拉一次。
 *
 * 辅助模型以前只读缓存——没在这个会话里点过「刷新模型」就没有列表，只能手填模型名。
 * 现在缺缓存会主动去拉，和主模型看到的是同一份清单。
 */
export function useProviderModels(config: ChatConfig, baseUrl: string, enabled: boolean) {
  const [models, setModels] = useState<ModelInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)
  // 设置页里 config 是草稿对象，改一个字就是新引用；依赖只跟地址和 Key，
  // 否则每敲一个字符都会重新拉一次模型列表
  const configRef = useRef(config)
  configRef.current = config

  useEffect(() => {
    if (!baseUrl) {
      setModels([])
      setFailed(false)
      return
    }
    const cached = loadCachedModels(baseUrl, resolveProtocol('auto', baseUrl))
    if (cached) {
      setModels(cached)
      setFailed(false)
      return
    }
    setModels([])
    if (!enabled) return
    const current = configRef.current
    const apiKey = keyForProvider(current, baseUrl)
    if (!apiKey) {
      setFailed(true)
      return
    }
    let alive = true
    setLoading(true)
    setFailed(false)
    fetchModels({ ...current, baseUrl, apiKey, protocol: 'auto' })
      .then((list) => {
        if (alive) setModels(list)
      })
      .catch(() => {
        if (alive) setFailed(true)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, config.baseUrl, config.apiKey, enabled, tick])

  return { models, loading, failed, reload: () => setTick((n) => n + 1) }
}

/**
 * 辅助模型选择：先定服务商，再从它的模型列表里选模型。
 *
 * 和主对话同一套逻辑（服务商 → /models 清单 → 点选），支持图片的排在前面并标「图」。
 * 服务商留空就跟随当前对话，模型留空就是当前模型——这也是最常用的那一种。
 */
export default function AuxModelPicker({
  title,
  hint,
  value,
  onChange,
  current,
  showToggle,
}: {
  title: string
  hint: string
  /** 辅助识图 / 辅助搜索 / 沙盒玩具模型，三个地方共用同一种形状 */
  value: AuxiliaryModel | undefined
  onChange: (next: AuxiliaryModel) => void
  /** 设置页里的草稿配置：地址和 Key 可能还没保存，列表要跟着草稿走 */
  current: ChatConfig
  /** 是否显示「已开启 / 关闭」开关；沙盒里只有一个用途，不需要这个开关 */
  showToggle?: boolean
}) {
  const providers = listProviders(current)
  const enabled = showToggle === false ? true : (value?.enabled ?? false)
  const picked = value?.baseUrl ?? ''
  // 留空 = 跟随当前对话的服务商
  const baseUrl = picked || current.baseUrl
  const { models, loading, failed, reload } = useProviderModels(current, baseUrl, enabled)
  const [query, setQuery] = useState('')

  const patch = (next: Partial<AuxiliaryModel>) =>
    onChange({ enabled: true, baseUrl: '', model: '', ...value, ...next })

  // 能看图的排前面：识图的时候第一屏就该是这些
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return models
      .filter((m) => (q ? m.id.toLowerCase().includes(q) || (m.label ?? '').toLowerCase().includes(q) : true))
      .sort((a, b) => Number(Boolean(b.vision)) - Number(Boolean(a.vision)))
  }, [models, query])

  return (
    <div className="mb-3 rounded-lg bg-neutral-50 p-2">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-xs text-neutral-600">{title}</span>
        {showToggle !== false && (
          <button
            className={`rounded-full px-2 py-0.5 text-[10px] ${
              enabled ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
            }`}
            onClick={() => onChange({ enabled: !enabled, baseUrl: value?.baseUrl, model: value?.model })}
          >
            {enabled ? '已开启' : '关闭'}
          </button>
        )}
      </div>

      {enabled && (
        <>
          <div className="mb-1.5 flex gap-1 overflow-x-auto pb-0.5">
            <button
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${
                picked ? 'bg-white text-neutral-500' : 'bg-neutral-900 text-white'
              }`}
              onClick={() => patch({ baseUrl: '', model: '' })}
            >
              当前服务商
            </button>
            {providers
              .filter((p) => !p.current)
              .map((p) => (
                <button
                  key={p.baseUrl}
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${
                    picked === p.baseUrl ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
                  }`}
                  onClick={() => patch({ baseUrl: p.baseUrl, model: '' })}
                >
                  {p.label}
                </button>
              ))}
          </div>

          <div className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
            <input
              className="w-full border-b border-neutral-100 px-2.5 py-1.5 text-[11px] outline-none placeholder:text-neutral-400"
              placeholder={models.length > 0 ? `在 ${models.length} 个模型里搜` : '模型名'}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="max-h-40 overflow-y-auto">
              {!picked && (
                <button
                  className={`flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11px] ${
                    !value?.model ? 'bg-neutral-900 text-white' : 'text-neutral-700'
                  }`}
                  onClick={() => patch({ model: '' })}
                >
                  <span className="truncate">沿用当前对话的模型</span>
                  <span className={`shrink-0 text-[10px] ${!value?.model ? 'text-white/60' : 'text-neutral-400'}`}>
                    {current.model}
                  </span>
                </button>
              )}

              {loading && <p className="px-2.5 py-2 text-[11px] text-neutral-400">正在获取模型列表…</p>}
              {!loading && failed && (
                <p className="px-2.5 py-2 text-[11px] leading-relaxed text-neutral-400">
                  没拿到这个服务商的模型列表，
                  <button className="text-blue-600" onClick={reload}>
                    重试
                  </button>
                  或在下面手填。
                </p>
              )}
              {!loading &&
                visible.map((model) => {
                  const active = value?.model === model.id
                  return (
                    <button
                      key={model.id}
                      className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left ${
                        active ? 'bg-neutral-900 text-white' : 'text-neutral-700'
                      }`}
                      onClick={() => patch({ model: model.id })}
                    >
                      <span className="min-w-0 truncate text-[11px]">{model.label ?? model.id}</span>
                      <span className={`shrink-0 text-[10px] ${active ? 'text-white/60' : 'text-neutral-400'}`}>
                        {model.vision ? '图 · ' : ''}
                        {model.contextLength ? `${Math.round(model.contextLength / 1000)}k` : model.id}
                      </span>
                    </button>
                  )
                })}
              {!loading && !failed && visible.length === 0 && models.length > 0 && (
                <p className="px-2.5 py-2 text-[11px] text-neutral-400">没有匹配的模型</p>
              )}
            </div>
          </div>

          {(failed || models.length === 0) && (
            <input
              className={`${field} mt-1.5`}
              placeholder="手填模型名（留空用当前模型）"
              value={value?.model ?? ''}
              onChange={(e) => patch({ model: e.target.value })}
            />
          )}

          <p className="mt-1.5 text-[10px] leading-relaxed text-neutral-400">{hint}</p>
        </>
      )}
    </div>
  )
}

