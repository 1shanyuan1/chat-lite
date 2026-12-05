/**
 * 美化包语料压测：用**真实渲染管线**（分隔符归一化 → remark-math → rehype-katex）跑一遍
 * 309 条真实美化包用例，统计能正常渲染的比例。
 *
 * 用法：npm run latexbench
 * 语料：默认取同级目录的 latex研究 工作区，可用 CORPUS=<路径> 覆盖
 *   ../latex研究/12.2夜成品/_work/cases_122.json
 *
 * 每条用例按四种写法各渲染一次（行内 $…$ / 展示 $$…$$ / \(…\) / 裸写），
 * 「全过」才算这条通过——美化包在真实对话里这四种形态都会出现。
 */
import { existsSync, readFileSync } from 'node:fs'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkMath from 'remark-math'
import remarkRehype from 'remark-rehype'
import rehypeKatex from 'rehype-katex'
import { toHtml } from 'hast-util-to-html'
import { normalizeLatexDelimiters } from '@/ui/latex'

const corpusPath = process.env.CORPUS ?? '../latex研究/12.2夜成品/_work/cases_122.json'
if (!existsSync(corpusPath)) {
  console.error(`找不到语料：${corpusPath}\n用 CORPUS=<路径> 指定 cases_122.json`)
  process.exit(1)
}

const cases = JSON.parse(readFileSync(corpusPath, 'utf-8'))
const proc = unified()
  .use(remarkParse)
  .use(remarkMath)
  .use(remarkRehype)
  .use(rehypeKatex, { strict: false, maxExpand: 20000 })

const render = (md) => {
  const html = toHtml(proc.runSync(proc.parse(md)))
  return { ok: !html.includes('katex-error'), html }
}

const wraps = [
  ['$…$', (x) => `$${x}$`],
  ['$$…$$', (x) => `$$\n${x}\n$$`],
  ['\\(…\\)', (x) => `\\(${x}\\)`],
  ['裸', (x) => x],
]

const groups = new Map()
const perWrap = new Map()
const fails = []

for (const item of cases) {
  // 语料里有些用例自带 $…$：先剥掉外围定界符再按四种写法包
  const body = item.x.replace(/^\$+([\s\S]*)\$+$/, '$1')
  const group = item.n.includes('·') ? item.n.split('·')[1] : item.n
  const bucket = groups.get(group) ?? { ok: 0, total: 0 }
  bucket.total++
  groups.set(group, bucket)

  let allOk = true
  for (const [label, wrap] of wraps) {
    const { ok, html } = render(normalizeLatexDelimiters(wrap(body)))
    if (ok) perWrap.set(label, (perWrap.get(label) ?? 0) + 1)
    else {
      allOk = false
      const why = /title="([^"]{0,90})/.exec(html)?.[1]?.replace(/&#x27;/g, "'") ?? '?'
      fails.push({ name: item.n, wrap: label, why })
    }
  }
  if (allOk) bucket.ok++
}

console.log('按定界符：')
for (const [label] of wraps) {
  const hit = perWrap.get(label) ?? 0
  console.log(`  ${label.padEnd(8)} ${hit}/${cases.length} (${((hit / cases.length) * 100).toFixed(1)}%)`)
}

console.log('\n按分组（四种写法全过）：')
let ok = 0
let total = 0
for (const [group, d] of groups) {
  console.log(`  ${group.padEnd(10)} ${String(d.ok).padStart(3)}/${d.total} (${((d.ok / d.total) * 100).toFixed(0)}%)`)
  ok += d.ok
  total += d.total
}
console.log(`  ${'合计'.padEnd(9)} ${String(ok).padStart(3)}/${total} (${((ok / total) * 100).toFixed(1)}%)`)

if (fails.length > 0) {
  const bucket = new Map()
  for (const f of fails) {
    const kind = `${f.wrap} :: ${f.why.replace(/at position \d+.*/, '').replace(/:\s*….*/, '').slice(0, 60)}`
    bucket.set(kind, (bucket.get(kind) ?? 0) + 1)
  }
  console.log('\n残余失败：')
  for (const [kind, n] of [...bucket].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${String(n).padStart(3)} ${kind}`)
  }

  const seen = new Set()
  console.log('\n失败用例（按卡去重）：')
  for (const f of fails) {
    const key = f.name.split('·')[0]
    if (seen.has(key)) continue
    seen.add(key)
    console.log(`  ${f.name} | ${f.wrap} | ${f.why.slice(0, 70)}`)
  }
}
