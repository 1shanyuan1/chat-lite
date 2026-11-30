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
  'gather',
  'gather*',
  'gathered',
  'multline',
  'multline*',
  'split',
  'cases',
  'matrix',
  'pmatrix',
  'bmatrix',
  'Bmatrix',
  'vmatrix',
  'Vmatrix',
  'smallmatrix',
  'array',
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
            out += inner.includes('\n') ? displayBlock(inner, out) : `$${inner}$`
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
            out += displayBlock(inner, out)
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
            out += displayBlock(text.slice(i, end), out)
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
      const close = findDollarClose(text, i + run, double)
      if (close >= 0) {
        out += text.slice(i, close + (double ? 2 : 1))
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
 * 输入 Markdown 原文，输出只改过 LaTeX 分隔符的 Markdown。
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
