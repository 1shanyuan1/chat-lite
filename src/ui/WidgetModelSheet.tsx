import { useEffect, useMemo, useState } from 'react'
import { useApp } from '@/chat/store'
import { resolveProtocol } from '@/chat/protocol'
import { reasoningEfforts } from '@/chat/reasoning/resolve'
import AuxModelPicker, { useProviderModels } from './aux-model-picker'

/**
 * 小页面的「模型」面板：放大看的那个全屏视图里点出来。
 *
 * 和作品的模型页同一套控件（模型 / 思考档位 / 温度 / 输出上限），一份配置所有小页面共用——
 * 小页面不是项目，没有"每个一份"这回事。
 *
 * 这里**没有「接一条对话」**：小页面天然属于当前会话，这一问就是会话的下一轮，
 * 前文自然在、问答也留痕。不单独配模型时跟随当前会话，只读显示它的配置。
 */
export default function WidgetModelSheet({ onClose }: { onClose: () => void }) {
  const config = useApp((s) => s.config)
  const saveConfig = useApp((s) => s.saveConfig)
  const own = config.widgetModel

  const baseUrl = own?.baseUrl?.trim() || config.baseUrl
  const modelId = own?.model?.trim() || config.model
  const protocol = resolveProtocol('auto', baseUrl)
  const { models } = useProviderModels(config, baseUrl, true)
  const meta = useMemo(() => models.find((item) => item.id === modelId), [models, modelId])
  const efforts = useMemo(
    () => reasoningEfforts(protocol, baseUrl, modelId, meta),
    [protocol, baseUrl, modelId, meta]
  )
  // 没单独配就跟随会话：显示并实际使用会话那套采样参数（resolveSandboxTarget 也会继承）
  const activeReasoning = own?.model?.trim() ? own?.reasoning : config.reasoningLevel
  const reasoningLabel = efforts.find((e) => e.id === activeReasoning)?.label ?? activeReasoning

  const patch = (next: Partial<NonNullable<typeof own>>) => {
    const base = own ?? { baseUrl: '', model: '' }
    const value = { ...base, ...next }
    // 没选模型就不留一份空配置：留空 = 跟当前对话同一个模型
    saveConfig({ widgetModel: value.model?.trim() ? value : undefined })
  }

  const [temp, setTemp] = useState('')
  const [maxOut, setMaxOut] = useState('')
  useEffect(() => {
    setTemp(own?.temperature != null ? String(own.temperature) : '')
    setMaxOut(own?.maxTokens != null ? String(own.maxTokens) : '')
  }, [own?.temperature, own?.maxTokens])

  const commitTemp = () => {
    const text = temp.trim()
    if (!text) {
      patch({ temperature: undefined })
      return
    }
    const value = Number(text)
    if (!Number.isFinite(value)) return
    patch({ temperature: Math.min(2, Math.max(0, value)) })
  }

  const commitMax = () => {
    const text = maxOut.trim()
    if (!text) {
      patch({ maxTokens: undefined })
      return
    }
    const value = Math.round(Number(text))
    if (!Number.isFinite(value) || value <= 0) return
    patch({ maxTokens: Math.min(200_000, value) })
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end bg-black/30" onClick={onClose} role="presentation">
      <div
        className="max-h-[82vh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(16px,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[13px] text-neutral-800">小页面的模型</span>
          <button className="rounded-full bg-neutral-100 px-3 py-1 text-[11px] text-neutral-600" onClick={onClose}>
            完成
          </button>
        </div>

        <AuxModelPicker
          title="小页面调 AI 时用它"
          hint="留空就是这条会话正在用的模型；单独选了才覆盖它，且只影响消息里的小页面。"
          value={own?.model?.trim() ? { enabled: true, baseUrl: own.baseUrl, model: own.model } : undefined}
          onChange={(next) => patch({ baseUrl: next.baseUrl?.trim() ?? '', model: next.model?.trim() ?? '' })}
          current={config}
          showToggle={false}
        />

        <div className="mt-2 rounded-lg bg-neutral-50 p-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-neutral-600">思考</span>
            <span className="text-[10px] text-neutral-400">
              {efforts.length === 0
                ? '这个模型不支持'
                : activeReasoning
                  ? `跟随会话：${reasoningLabel}`
                  : own?.model?.trim()
                    ? '跟服务商默认'
                    : '会话也没选（跟服务商默认）'}
            </span>
          </div>
          {efforts.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              <button
                className={`rounded-full px-2 py-0.5 text-[10px] ${
                  !own?.reasoning ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
                }`}
                title={own?.model?.trim() ? '用服务商默认' : `跟随会话当前设置（${reasoningLabel ?? '默认'}）`}
                onClick={() => patch({ reasoning: undefined })}
              >
                {own?.model?.trim() ? '默认' : `跟随会话${reasoningLabel ? `·${reasoningLabel}` : ''}`}
              </button>
              {efforts.map((item) => (
                <button
                  key={item.id}
                  className={`rounded-full px-2 py-0.5 text-[10px] ${
                    own?.reasoning === item.id ? 'bg-neutral-900 text-white' : 'bg-white text-neutral-500'
                  }`}
                  onClick={() => patch({ reasoning: item.id })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          <div className="mt-2 flex items-center gap-2">
            <label className="flex flex-1 items-center gap-1 rounded-md bg-white px-2 py-1">
              <span className="shrink-0 text-[10px] text-neutral-400">温度</span>
              <input
                className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-700 outline-none"
                inputMode="decimal"
                value={temp}
                placeholder="0.7"
                onChange={(e) => setTemp(e.target.value)}
                onBlur={commitTemp}
              />
            </label>
            <label className="flex flex-1 items-center gap-1 rounded-md bg-white px-2 py-1">
              <span className="shrink-0 text-[10px] text-neutral-400">上限</span>
              <input
                className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-700 outline-none"
                inputMode="numeric"
                value={maxOut}
                placeholder="默认"
                onChange={(e) => setMaxOut(e.target.value)}
                onBlur={commitMax}
              />
            </label>
          </div>
        </div>

        <p className="mt-2 text-[10px] leading-relaxed text-neutral-400">
          小页面不是作品：不会落成项目、也不参与沙盒的权限模式；沿用当前会话并留痕；关掉「小页面调 AI」之后这些都不存在。
        </p>
      </div>
    </div>
  )
}
