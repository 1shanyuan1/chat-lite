# Chat Lite 的 KaTeX 方言

> 写于 2026-12-04。这份文档说明 Chat Lite 接受哪些 LaTeX 写法、会把什么改写成什么、什么坚决不做。
> 美化包作者按这份写，能少踩红字；改渲染层时按这份改，能少破兼容。

## 一、为什么需要一份「方言」文档

美化包（AI 聊天气泡/界面卡）生态是照着 **DeepSeek 安卓客户端** 那个渲染器写的，底层是 jlatexmath。
jlatexmath 的画布原语比 KaTeX 宽，于是同一个 `\fcolorbox{…}{…}{\begin{array}…}` 在那边正常、
在 KaTeX 这边直接红字。Chat Lite 用 KaTeX 渲染（性能与长对话友好），所以需要一层翻译：

```
美化包源码（jlatexmath 方言） → 卡片重写层 → KaTeX 方言 → 渲染
```

实测语料：58 份真实美化包拆出的 309 条用例（`12.2夜成品/_work/cases_122.json`），
按「行内 `$…$` / 展示 `$$…$$` / `\(…\)` / 裸写」四种写法全过计算：

| 配置 | 吞吐 |
|---|---:|
| 纯 KaTeX（无重写层） | 42.4% |
| 加重写层（2026.12.4.1） | **93.2%** |
| 对照：DeepSeek 安卓（jlatexmath） | 99.9% |

## 二、接受什么

### 定界符

| 写法 | 处理 |
|---|---|
| `$…$` | 行内公式 |
| `$$…$$` | 展示公式（独占一块时） |
| `\(…\)` | 归一化成 `$…$`；跨行则升为展示公式 |
| `\[…\]` | 归一化成展示公式 |
| 裸写环境 | 白名单内的 `\begin{…}` 自动包成展示公式 |

裸写白名单（21+5 种）：`equation` `equation*` `align` `align*` `alignat` `alignat*` `aligned`
`alignedat` `gather` `gather*` `gathered` `multline` `multline*` `split` `cases` `dcases`
`rcases` `drcases` `matrix` `pmatrix` `bmatrix` `Bmatrix` `vmatrix` `Vmatrix` `smallmatrix`
`array` `darray` `subarray`。只收数学环境，`document` 之类不在内。

### 金额保护

`$5`、`$5-$10`、`$5 million`、`$5 和 $10` 这类按金额处理，成对转义成 `\$`，
不会被 markdown 层当成公式吃掉。`$2x$`、`$1+1$` 这类有公式信号的仍然按公式渲染。

### 代码免疫

围栏代码块、行内代码里的反斜杠与 `$` 原样保留，不进归一化，也不进重写层。

## 三、重写成什么（卡片重写层，六步）

只在公式内部动手，顺序敏感：

| 步 | 输入 | 输出 | 理由 |
|---|---|---|---|
| 1 | `\scalebox{0.7}[0.9]{内容}` | `{内容}` | KaTeX 无变换原语，真缩放做不到，剥壳保内容 |
| 2 | `\begin{minipage}{宽}…\end{minipage}` | `\begin{array}{l}…\end{array}` | minipage 只是排版容器 |
| 3 | `\fcolorbox` / `\colorbox` / `\fbox` / `\mbox` / `\text` / `\textsf` / `\textrm` / `\raisebox` / `\parbox` 的内容里含 `\begin{array}` | 内容整段包 `$…$` | 这些容器内容是文本模式，KaTeX 里 `$` 在文本模式开数学 |
| 4 | `\begin{array}{l@{\hspace{-1.2cm}}l}` | `\begin{array}{ll}` | KaTeX 不认 `@{}` 列间距微调 |
| 5 | `\rule{3.5}{0.5}` | `\rule{3.5cm}{0.5cm}` | KaTeX 要求带单位 |
| 6 | `\rotatebox{20}{内容}` / `\resizebox{w}{h}{内容}` | `{内容}` | 同上，旋转/缩放降级为直排原尺寸 |

### 三条容易写错的实现约定

1. **`$` 可以嵌套，但只能在文本模式容器里嵌。** 只要每一层 `$…$` 都落在某个容器的内容里
   （`\fcolorbox{}{}{$…$}`），三层嵌套照常渲染。所以第 3 步必须**递归**：
   只解最外一层，里层 array 照样报「Can't use function \begin in text mode」。
   反过来，内容**顶层**已经有 `$` 的不再包——那才会落进数学模式报错。
2. **行内 `$…$` 包整卡时要升级成展示公式。** 行内公式遇到第一个 `$` 就收尾，
   而重写层会往卡里插 `$`；不升级就会被腰斩成「半截源码 + 半个公式」。
   卡内自带 `$` 的（`\rotatebox{20}{$\textsf{◅}$}`）也靠这条救回来。
3. **安全阀按步回退。** 第 3 步会插 `$`，插完校验未转义 `$` 的奇偶；变了说明配歪了，
   只回退这一步，其余五步保留。整条回退会把本来能修好的卡一起丢掉。

## 四、明确不做

| 写法 | 原因 |
|---|---|
| `\scalebox` 真缩放 / `\rotatebox` 真旋转 | KaTeX 没有变换原语，宏也做不到；剥壳是唯一正确姿势 |
| `\multicolumn` / `\rowcolor` / `\cline` | 超出 KaTeX array 的能力边界，工作量不成比例 |
| 数学模式里直接写 `$` | KaTeX 词法层硬限制（`Can't use function '$' in math mode`） |
| 29KB 级像素画 | KaTeX 递归栈溢出，属规模不可达；手机上本来也画不动 |
| `\href` / `\html*` | XSS 面；`trust` 只按命令粒度放行 `\includegraphics` |

## 五、设置里的三个开关

设置 → 公式：

- **美化包兼容宏包**（默认关）：`\mbox → \text`、`\vspace{…} → \vphantom{#1}`、
  `\ovalbox → \fbox`、`\cdotp → \text{·}`、`\blacktriangleleft → \text{◀}`、
  `\blacktriangleright → \text{▶}`。
  **符号类垫片必须落回 `\text{字符}`**：KaTeX 的文本模式不认数学符号命令，
  写成 `\blacktriangleleft → \bullet` 在 `\textsf{…}` 里照样 Undefined。
- **公式里放真图片**（默认关）：按命令粒度放行 `\includegraphics`，且只认 `http/https`。
- **自定义宏**：一行一个 `\def\RR{\mathbb{R}}` / `\newcommand{\half}{\tfrac{1}{2}}`，
  或整段 JSON `{"\\RR": "\\mathbb{R}"}`；解析不出来的行跳过。

`maxExpand` 固定 20000（默认 1000 会撞「Too many expansions」）。

## 六、LaTeX 卡与 HTML 卡怎么选

两条地基都在，能力上限不同：

- **HTML/CSS 卡**（酒馆派，regex + 内联 HTML）：能交互、能写脚本、布局自由。
  结构复杂的面板、抽屉、菜单、按钮优先走这条。
- **LaTeX 卡**（DeepSeek 派，美化包）：纯静态、跨端一致性好、导出/截图稳定。
  轻量气泡、状态栏、对话流优先走这条。

试图让 KaTeX 吃下所有 LaTeX 卡，不如把复杂卡写成 HTML。

## 七、复跑与验收

- 语料吞吐：`npm run latexbench`（默认读同级 `../latex研究/12.2夜成品/_work/cases_122.json`，
  可用 `CORPUS=<路径>` 指定）
- 单元断言：`npm run selfcheck`（含重写层六步、嵌套解锁、行内升级、幂等、宏解析、trust 规则）
- 真机抽验：ChatLite Android 上发 C04/C05/C57 三张卡 + 一条纯公式，
  核对宽度、字形、超宽卡横滚、红字行为

### 已知残余（不再追）

| 现象 | 条数 | 说明 |
|---|---:|---|
| 装饰用组合字符（`*̩̩͙`）报 Unknown accent | 6 | KaTeX 把组合附加符当 accent，不认这一颗；美化包的纯装饰，剥掉会变形 |
| 29KB 级像素画递归栈溢出 | ~20 | KaTeX 实现细节，手机上本来也画不动 |
| `\multicolumn` | 1 | 超出 array 能力边界 |
| 手工「解锁改写」变体 | 14 | 语料里人工预插 `$` 的假想写法，真实模型输出不会这样 |

