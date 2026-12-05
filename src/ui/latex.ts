/**
 * LaTeX 分隔符归一化。
 *
 * remark-math 只认 $ / $$ 两种写法，但聊天里模型更常写 \( ... \) 与 \[ ... \]，
 * 偶尔还会直接甩一个 \begin{align} 出来。这里在进 Markdown 解析器之前把它们
 * 改写成美元写法，同时跳过 fenced code、行内代码、转义反斜杠与已有的 $ 公式，
 * 避免把代码里的反斜杠、金额里的美元符号误伤成公式。
 */

/** 允许裸写（不带 $ / \[ \]）的展示环境；只收数学环境，别把 document 也包进来 */
const DISPLAY_ENVS = new Set([
  'equation',
  'equation*',
  'align',
  'align*',
  'alignat',
  'alignat*',
  'aligned',
  'alignedat',
  'gather',
  'gather*',
  'gathered',
  'multline',
  'multline*',
  'split',
  'cases',
  'dcases',
  'rcases',
  'drcases',
  'matrix',
  'pmatrix',
  'bmatrix',
  'Bmatrix',
  'vmatrix',
  'Vmatrix',
  'smallmatrix',
  'array',
  'darray',
  'subarray',
])

/** 代码块原样保留；其余段落才做分隔符改写 */
function splitFences(md: string): Array<{ text: string; code: boolean }> {
  const lines = md.split('\n')
  const chunks: Array<{ text: string; code: boolean }> = []
  let buffer: string[] = []

  const flush = (code: boolean) => {
    if (buffer.length === 0) return
    chunks.push({ text: buffer.join('\n'), code })
    buffer = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    // 反引号围栏的 info 串里不能再出现反引号，否则不是围栏
    if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
      flush(false)
      const fence = open[1][0]
      const length = open[1].length
      const block = [line]
      i++
      while (i < lines.length) {
        const next = lines[i]
        block.push(next)
        i++
        const close = new RegExp(`^ {0,3}${fence}{${length},}[ \\t]*$`).test(next)
        if (close) break
      }
      i--
      chunks.push({ text: block.join('\n'), code: true })
      continue
    }
    buffer.push(line)
  }

  flush(false)
  return chunks
}

function countRun(text: string, from: number, char: string): number {
  let n = 0
  while (text[from + n] === char) n++
  return n
}

/** 统计 token 前面连续反斜杠的数量，判断这个 token 是不是被转义掉了 */
function backslashesBefore(text: string, index: number): number {
  let n = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) n++
  return n
}

/** 找行内代码的闭合反引号：长度必须与开头一致，且不跨空行 */
function findCodeClose(text: string, from: number, length: number): number {
  let i = from
  while (i < text.length) {
    const index = text.indexOf('`', i)
    if (index < 0) return -1
    const run = countRun(text, index, '`')
    if (run === length) {
      if (/\n[ \t]*\n/.test(text.slice(from, index))) return -1
      return index
    }
    i = index + run
  }
  return -1
}

/**
 * 找 \( 或 \[ 的闭合符。
 * sameParagraph：行内公式不允许跨空行，避免一个没闭合的 \( 把后面几段都吞了。
 */
function findDelimiterClose(
  text: string,
  from: number,
  char: ')' | ']',
  sameParagraph: boolean
): number {
  const token = `\\${char}`
  let i = from
  while (i < text.length) {
    const index = text.indexOf(token, i)
    if (index < 0) return -1
    if (backslashesBefore(text, index) % 2 === 1) {
      i = index + token.length
      continue
    }
    if (sameParagraph && /\n[ \t]*\n/.test(text.slice(from, index))) return -1
    return index
  }
  return -1
}

/** 找 $ / $$ 的闭合符；已有公式整段跳过，避免把里面的 \begin 再包一层 */
function findDollarClose(text: string, from: number, double: boolean): number {  const token = double ? '$$' : '$'
  let i = from
  while (i < text.length) {
    const index = text.indexOf(token, i)
    if (index < 0) return -1
    if (backslashesBefore(text, index) % 2 === 1) {
      i = index + token.length
      continue
    }
    if (!double && text[index + 1] === '$') {
      i = index + 2
      continue
    }
    if (!double && /\n[ \t]*\n/.test(text.slice(from, index))) return -1
    return index
  }
  return -1
}

/** 裸环境：从 \begin{env} 之后开始找同名的 \end{env}，支持同名嵌套 */
function findEnvEnd(text: string, env: string, from: number): number {
  const open = `\\begin{${env}}`
  const close = `\\end{${env}}`
  let depth = 1
  let i = from
  while (i < text.length) {
    const nextOpen = text.indexOf(open, i)
    const nextClose = text.indexOf(close, i)
    if (nextClose < 0) return -1
    if (nextOpen >= 0 && nextOpen < nextClose) {
      depth++
      i = nextOpen + open.length
      continue
    }
    depth--
    i = nextClose + close.length
    if (depth === 0) return i
  }
  return -1
}

/** 展示公式单独成块：前后补换行，避免和正文黏在同一段 */
function displayBlock(body: string, out: string): string {
  const lead = out.length === 0 || out.endsWith('\n') ? '' : '\n'
  return `${lead}$$\n${body.trim()}\n$$\n`
}

/**
 * remark-math 的行内公式允许空格，中文里的「$5 和 $10」会被当成公式。
 * 这里只把「明显是金额」的 $ 转义成 \$：宁可极少数数字公式按原文显示，
 * 也不能把价格、年份吃掉。真正的公式通常带运算符、反斜杠或 ^/_。
 */
function looksLikeCurrency(inner: string, after: string | undefined): boolean {
  if (!/^\s*\d/.test(inner)) return false
  // $5 到 $10 / $5-$10：闭合符后面紧跟数字，基本是两个金额
  if (after && /\d/.test(after)) return true
  const body = inner.trim()
  if (!body) return false
  // 强公式信号：命令、上下标、等号、四则运算、花括号
  if (/[\\^_{}=+*/<>|]/.test(body)) return false
  // 以运算符结尾（如 "$5 - $ 10"），不像公式
  if (/[+\-*/=<>|,]\s*$/.test(body)) return true
  if (/[\u4e00-\u9fff]/.test(body)) return true
  // 带空格的多词内容（$5 million、$5 and ...）按金额处理
  if (/\s/.test(body)) return true
  // 纯数字、千分位、小数金额
  if (!/[A-Za-z]/.test(body)) return true
  // 2x、abc 这类单段字母数字仍然留给行内公式
  return false
}

/* ---------------- 卡片重写层：jlatexmath 方言 → KaTeX 方言 ---------------- */

/**
 * 美化包（「画卡」）生态是照着 DeepSeek 安卓客户端的 jlatexmath 写的，那个引擎的
 * 画布原语比 KaTeX 宽：`\scalebox` 能真缩放、`\fcolorbox` 的内容当数学模式、
 * `array` 认 `@{…}` 列规格、`\rule` 可以不带单位。同一批语料（309 条真实美化包），
 * 现状配置在 KaTeX 上只有 42%，失败几乎全出在这几个结构差异上。
 *
 * 这里在渲染前把「jlatexmath 方言」改写成「KaTeX 方言」：
 * `\scalebox` 剥壳（KaTeX 无变换原语，降级为原尺寸是唯一正确姿势）、
 * 文本模式容器里的 array 用 `$…$` 解锁（KaTeX 里 `$` 在 text 模式开数学）、
 * 列规格丢掉 `@{}`、`\rule` 补单位。实测语料吞吐 42% → 93%。
 *
 * 只在「公式内部」动手（见 transformText 的各分支），正文与代码块一律不碰；
 * 普通公式没有这些命令，扫描一遍即原样返回。
 */

/** 花括号配对扫描：s[start] 必须是 '{'，返回配对的 '}' 下标，找不到返回 -1 */
function matchBrace(s: string, start: number): number {
  let depth = 0
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * 参数之间要跳换行：美化包原文常把 `\fcolorbox{边色}\n{底色}\n{内容}` 写成一列，
 * 只跳空格会整条跳过（这是移植时踩过的坑之一）。
 */
function skipSpace(s: string, from: number): number {
  let i = from
  while (i < s.length && /\s/.test(s[i])) i++
  return i
}

/** `\scalebox{系数}[可选]{内容}` → `{内容}`：KaTeX 没有变换原语，缩放只能降级为原尺寸 */
function dropScalebox(src: string): string {
  return src.replace(/\\scalebox\s*\{[^{}]*\}(?:\[[^\]]*\])?\s*\{/g, '{')
}

/** `minipage` 只是排版容器，转成左对齐单列 array */
function stripMinipage(src: string): string {
  return src
    .replace(/\\begin\{minipage\}(?:\[[^\]]*\])?\{[^{}]*\}/g, '\\begin{array}{l}')
    .replace(/\\end\{minipage\}/g, '\\end{array}')
}

/**
 * 一路剥掉「整段就是一个花括号组」的外壳，返回最里层的内容。
 * 判据必须是「配对后剩余部分 trim 为空」，不能要求「配对紧贴末尾」——
 * 原文常写 `…\end{array}\n}`，差这一个判据就会把整条 fcolorbox 漏掉。
 */
function peelBraces(group: string): string {
  let body = group.trim()
  for (let guard = 0; guard < 8; guard++) {
    if (!body.startsWith('{')) break
    const close = matchBrace(body, 0)
    if (close < 0 || body.slice(close + 1).trim() !== '') break
    body = body.slice(1, close).trim()
  }
  return body
}

/** 内容里（任意深度）是否出现 `\begin{array}` */
function containsArray(s: string): boolean {
  return s.includes('\\begin{array}')
}

/**
 * 花括号深度 0 处是否有 `$`。
 * 有的话不能再包一层：包完那个 `$` 就落进数学模式，KaTeX 直接报「Can't use function '$'」。
 * 藏在别的容器参数里的 `$`（美化包常见的 `\rotatebox{20}{$\textsf{◅}$}`）不受影响，
 * 那一层的 `$` 仍然在文本模式里，可以正常开数学。
 */
function hasTopLevelDollar(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') depth--
    else if (depth === 0 && s[i] === '$' && backslashesBefore(s, i) % 2 === 0) return true
  }
  return false
}

/**
 * 文本模式容器（KaTeX 语义）→ 参数个数。
 * 这些容器的内容里写 `\begin{array}` 会直接报「Can't use function \begin in text mode」，
 * 包一层 `$…$` 就把它拉回数学模式。
 * 顺序按「长的在前」排：`\textsf`/`\textrm` 不能被 `\text` 抢走。
 */
const BOX_ARGC: Record<string, number> = {
  fcolorbox: 3,
  colorbox: 2,
  raisebox: 2,
  parbox: 2,
  textsf: 1,
  textrm: 1,
  mbox: 1,
  fbox: 1,
  text: 1,
}
const BOX_RE = /\\(?:fcolorbox|colorbox|raisebox|parbox|textsf|textrm|mbox|fbox|text)(?![A-Za-z])/g

/**
 * 给文本模式容器里的 array 包 `$…$`。
 *
 * KaTeX 的 `$` 只能在 text 模式里开数学；只要每一层 `$…$` 都嵌在某个文本模式容器
 * （`\fcolorbox` / `\raisebox` / `\text`…）的内容里，嵌套是合法的——实测三层嵌套照常渲染。
 * 所以这里凡是内容里还含 array 的容器都整段拉回数学模式，并继续往下递归：
 * 少递归一层，里层的 array 就会以「Can't use function \begin in text mode」红掉。
 */
function unlockBoxes(src: string): string {
  let out = ''
  let i = 0
  for (;;) {
    BOX_RE.lastIndex = i
    const hit = BOX_RE.exec(src)
    if (!hit) {
      out += src.slice(i)
      break
    }
    const idx = hit.index
    const tok = hit[0]
    const argc = BOX_ARGC[tok.slice(1)]
    let p = idx + tok.length
    const groups: string[] = []
    let ok = true
    for (let g = 0; g < argc; g++) {
      p = skipSpace(src, p)
      if (src[p] !== '{') {
        ok = false
        break
      }
      const close = matchBrace(src, p)
      if (close < 0) {
        ok = false
        break
      }
      groups.push(src.slice(p, close + 1))
      p = close + 1
    }
    // 参数形态不对（比如 \text 后面跟的不是花括号）：当普通文本跳过，别把后面的内容吃掉
    if (!ok) {
      out += src.slice(i, idx + tok.length)
      i = idx + tok.length
      continue
    }
    const content = groups[groups.length - 1]
    const head = tok + groups.slice(0, -1).join('')
    const inner = peelBraces(content)
    // 剥壳后还含 array：整段拉回数学模式；顶层自带 $ 的不包（会套娃报错）
    const wrap = containsArray(inner) && !hasTopLevelDollar(inner)
    out += src.slice(i, idx) + head
    out += wrap ? `{$${unlockBoxes(inner)}$}` : `{${unlockBoxes(content.slice(1, -1))}}`
    i = p
  }
  return out
}

/**
 * `\begin{array}{列规格}` 里剥掉 `@表达式`：KaTeX 不认 `@{…}`，
 * 而美化包用它做列间距微调（`@{\hspace{-1.2cm}}`）。
 * 必须用花括号配对扫描而不是正则——`@{…}` 里的花括号可以嵌套，还有 `@\cmd{…}` 和裸 `@` 写法。
 */
function stripColumnAt(spec: string): string {
  let out = ''
  let i = 0
  while (i < spec.length) {
    if (spec[i] !== '@') {
      out += spec[i]
      i++
      continue
    }
    i++
    if (spec[i] === '{') {
      const close = matchBrace(spec, i)
      i = close < 0 ? spec.length : close + 1
    } else if (spec[i] === '\\') {
      i++
      while (i < spec.length && /[A-Za-z]/.test(spec[i])) i++
      if (spec[i] === '{') {
        const close = matchBrace(spec, i)
        i = close < 0 ? spec.length : close + 1
      }
    } else {
      i++ // 裸 @：吃掉紧跟的一个字符（通常是空格或单个符号）
    }
  }
  return out
}

/** 匹配 `\begin{array}{`（列规格前允许空白：原文常写成 `\begin{array} {@{}ll}`） */
const ARRAY_OPEN = /\\begin\s*\{array\}\s*\{/g

function fixColspec(src: string): string {
  let out = ''
  let i = 0
  ARRAY_OPEN.lastIndex = 0
  for (;;) {
    ARRAY_OPEN.lastIndex = i
    const hit = ARRAY_OPEN.exec(src)
    if (!hit) {
      out += src.slice(i)
      break
    }
    const brace = hit.index + hit[0].length - 1
    const close = matchBrace(src, brace)
    if (close < 0) {
      out += src.slice(i)
      break
    }
    out += src.slice(i, brace + 1) + stripColumnAt(src.slice(brace + 1, close)) + '}'
    i = close + 1
  }
  return out
}

/** `\rule{3.5}{0.5}`：两个参数没单位时补 cm（KaTeX 要求带单位，jlatexmath 不要求） */
function fixRuleUnits(src: string): string {
  return src.replace(/\\rule\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, (all, w: string, h: string) => {
    const unit = (v: string) => (/[A-Za-z]/.test(v.trim()) ? v : `${v.trim()}cm`)
    return `\\rule{${unit(w)}}{${unit(h)}}`
  })
}

/** 统计未转义 `$` 的奇偶：重写层只做「加一对 $」的操作，奇偶变了就说明加歪了 */
function dollarParity(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '$' && backslashesBefore(s, i) % 2 === 0) n++
  }
  return n % 2
}

/**
 * 「这是一整张美化包卡」的形状判据：同时出现 `\begin{array}` 与（fcolorbox / colorbox / scalebox）。
 * 只用来决定「行内 `$…$` 要不要升级成展示公式」——重写层本身按公式段落生效，
 * 不看这个判据（普通公式里没有这些命令，改写是恒等变换）。
 */
export function looksLikeLatexCard(text: string): boolean {
  if (!text.includes('\\begin{array}')) return false
  return text.includes('\\fcolorbox') || text.includes('\\colorbox') || text.includes('\\scalebox')
}

/** 出现这些命令才值得进重写层；普通公式（$x^2+y^2$）连一次扫描都不做 */
const REWRITE_HINTS = [
  '\\scalebox',
  '\\fcolorbox',
  '\\colorbox',
  '\\rotatebox',
  '\\resizebox',
  'minipage',
  '\\parbox',
  '\\raisebox',
  '\\fbox',
  '\\mbox',
  '\\text',
  '\\rule',
  '\\begin{array}',
]

/**
 * 卡片源码改写（六步，顺序敏感）：剥 scalebox → minipage 转 array → 解锁文本模式容器
 * → 列规格去 @{} → \rule 补单位 → rotatebox/resizebox 降级剥壳。
 *
 * unlock=false 用于「行内公式」：解锁会往公式里插 `$`，而行内公式遇到第一个 `$` 就收尾，
 * 插进去等于把公式腰斩。行内的整卡由调用方先升级成展示公式再解锁。
 *
 * 安全阀：解锁这一步单独校验 `$` 的奇偶，变了就只回退这一步（KaTeX 会直接红字），
 * 其余改写照常保留——整条回退会把已经能修好的卡一起丢掉。
 */
export function rewriteCardLatex(src: string, unlock = true): string {
  if (!REWRITE_HINTS.some((h) => src.includes(h))) return src
  let s = dropScalebox(src)
  s = stripMinipage(s)
  if (unlock) {
    const unlocked = unlockBoxes(s)
    if (dollarParity(unlocked) === dollarParity(s)) s = unlocked
  }
  s = fixColspec(s)
  s = fixRuleUnits(s)
  s = s.replace(/\\rotatebox(?:\[[^\]]*\])?\{[^{}]*\}\s*\{/g, '{')
  s = s.replace(/\\resizebox\s*\{[^{}]*\}\s*\{[^{}]*\}\s*\{/g, '{')
  return s
}

/** 花括号是否配对（用于判断行内公式是不是在卡中间被提前收尾了） */
function bracesBalanced(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') {
      depth--
      if (depth < 0) return false
    }
  }
  return depth === 0
}

/**
 * 美化包整卡的行内 `$…$`：卡内自带 `$`（如 `\rotatebox{20}{$\textsf{◅}$}`）时，
 * markdown 层的行内公式会在卡内那个 `$` 处提前收尾，整张卡被腰斩。
 * 这里从卡首命令起按花括号配对走出真正的卡尾，再取它后面的 `$` 当闭合符。
 * 找不到（或走出来不像卡）就返回 -1，交给原来的逻辑。
 */
function findCardClose(text: string, from: number): number {
  let p = skipSpace(text, from)
  if (text[p] !== '\\') return -1
  p++
  while (p < text.length && /[A-Za-z]/.test(text[p])) p++
  let end = p
  for (;;) {
    const q = skipSpace(text, end)
    if (text[q] !== '{') break
    const close = matchBrace(text, q)
    if (close < 0) return -1
    end = close + 1
  }
  if (end === p) return -1
  let i = end
  while (i < text.length) {
    const k = text.indexOf('$', i)
    if (k < 0) return -1
    if (backslashesBefore(text, k) % 2 === 1) {
      i = k + 1
      continue
    }
    return k
  }
  return -1
}

/** `\(…\)`：单行按行内公式，多行或整张卡按展示公式（卡里的 `$` 解锁只有展示公式兜得住） */
function inlineOrBlock(inner: string, out: string): string {
  if (inner.includes('\n') || looksLikeLatexCard(inner)) return displayBlock(rewriteCardLatex(inner), out)
  return `$${rewriteCardLatex(inner, false)}$`
}

/** 处理一段非代码文本 */
function transformText(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]

    if (ch === '`') {
      const run = countRun(text, i, '`')
      const close = findCodeClose(text, i + run, run)
      if (close >= 0) {
        out += text.slice(i, close + run)
        i = close + run
      } else {
        out += text.slice(i, i + run)
        i += run
      }
      continue
    }

    if (ch === '\\') {
      const next = text[i + 1]
      // 转义反斜杠、转义美元、转义反引号：原样吞掉两个字符
      if (next === '\\' || next === '$' || next === '`') {
        out += text.slice(i, i + 2)
        i += 2
        continue
      }
      if (next === '(') {
        const close = findDelimiterClose(text, i + 2, ')', true)
        if (close >= 0) {
          const inner = text.slice(i + 2, close).trim()
          if (inner) {
            out += inlineOrBlock(inner, out)
            i = close + 2
            continue
          }
        }
      }
      if (next === '[') {
        const close = findDelimiterClose(text, i + 2, ']', false)
        if (close >= 0) {
          const inner = text.slice(i + 2, close).trim()
          if (inner) {
            out += displayBlock(rewriteCardLatex(inner), out)
            i = close + 2
            continue
          }
        }
      }
      if (text.startsWith('\\begin{', i)) {
        const match = /^\\begin\{([A-Za-z]+\*?)\}/.exec(text.slice(i))
        if (match && DISPLAY_ENVS.has(match[1])) {
          const end = findEnvEnd(text, match[1], i + match[0].length)
          if (end > 0) {
            out += displayBlock(rewriteCardLatex(text.slice(i, end)), out)
            i = end
            continue
          }
        }
      }
      out += ch
      i++
      continue
    }

    if (ch === '$') {
      const run = countRun(text, i, '$')
      // 单个 $ 才可能是金额；$$...$$ 是明确的展示公式
      if (run === 1) {
        const close = findDollarClose(text, i + 1, false)
        if (close >= 0 && looksLikeCurrency(text.slice(i + 1, close), text[close + 1])) {
          // 成对转义：只转开头会让结尾的 $ 和下一个金额重新配对
          out += `\\$${text.slice(i + 1, close)}\\$`
          i = close + 1
          continue
        }
      }
      const double = run >= 2
      let close = findDollarClose(text, i + run, double)
      // 行内公式在卡中间被提前收尾（卡内自带 $）：改按花括号配对找真正的卡尾
      if (close >= 0 && !double && !bracesBalanced(text.slice(i + 1, close))) {
        const real = findCardClose(text, i + 1)
        if (real > 0 && looksLikeLatexCard(text.slice(i + 1, real))) close = real
      }
      if (close >= 0) {
        const inner = text.slice(i + run, close)
        if (double) {
          out += `$$${rewriteCardLatex(inner)}$$`
        } else if (looksLikeLatexCard(inner)) {
          // 行内 $…$ 里包着整张美化包卡：必须升级成 $$…$$。
          // 重写层要在卡里插 $…$（文本模式解锁 array），而 markdown 层的行内公式
          // 遇到第一个 $ 就收尾，卡会被腰斩成「源码 + 半个公式」。展示公式的收尾是 $$，
          // 单个 $ 不会截断它，所以升级后重写层的 $ 才是安全的。
          out += displayBlock(rewriteCardLatex(inner), out)
        } else {
          out += `$${rewriteCardLatex(inner, false)}$`
        }
        i = close + (double ? 2 : 1)
      } else {
        out += text.slice(i, i + run)
        i += run
      }
      continue
    }

    out += ch
    i++
  }
  return out
}

/**
 * 输入 Markdown 原文，输出改过 LaTeX 分隔符（以及美化包方言）的 Markdown。
 * 没有反斜杠公式时原样返回，不产生额外分配。
 */
export function normalizeLatexDelimiters(input: string): string {
  if (!input) return input
  if (
    !input.includes('\\(') &&
    !input.includes('\\[') &&
    !input.includes('\\begin{') &&
    !input.includes('$')
  ) {
    return input
  }
  const source = input.includes('\r') ? input.replace(/\r\n?/g, '\n') : input
  return splitFences(source)
    .map((chunk) => (chunk.code ? chunk.text : transformText(chunk.text)))
    .join('\n')
}
