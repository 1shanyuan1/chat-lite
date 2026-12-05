/**
 * 渲染块调试页（只在 dev 生效，npm run build 不会打包）：
 * 打开 http://localhost:5173/render-test.html 看渲染块的实际样子。
 *   ?off=1       关掉无感渲染，看「渲染 / 复制」按钮与点开后的效果
 *   ?act=full    自动点「渲染」再点「放大」，看全屏预览
 *   ?theme=dark  深色主题
 *   ?bubbles=0   平铺（不破出气泡）
 */
import { useEffect } from 'react'
import '@/styles.css'
import { createRoot } from 'react-dom/client'
import Markdown from '@/ui/Markdown'
import { useApp } from '@/chat/store'

const SAMPLE = `这是一段说明文字。

\`\`\`html
<!doctype html>
<html><head><style>body{margin:0;font:14px system-ui}.box{padding:12px;background:#eef}</style></head>
<body><div class="box">渲染块内容 OK</div><script>document.title='ran'</script></body></html>
\`\`\`

\`\`\`svg
<svg width="120" height="40" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="40" fill="#ddd"/><text x="10" y="25">SVG 块</text></svg>
\`\`\`

\`\`\`html
<html><body style="margin:0"><div style="height:1600px;background:linear-gradient(#eef,#fdd)">很高的页面</div></body></html>
\`\`\`

\`\`\`js
const a = 1
console.log(a)
\`\`\`
`

function clickByText(text: string) {
  const hit = [...document.querySelectorAll('button')].find((b) => b.textContent === text)
  ;(hit as HTMLButtonElement | undefined)?.click()
  return Boolean(hit)
}

function Probe() {
  useEffect(() => {
    const t = window.setTimeout(() => {
      const list = [...document.querySelectorAll('iframe')].map((f, i) => `${i}:${Math.round(f.getBoundingClientRect().height)}`)
      const el = document.getElementById('sizes')
      if (el) el.textContent = 'iframes ' + list.join(' ')
    }, 2500)
    return () => window.clearTimeout(t)
  }, [])
  return null
}

function App() {
  const immersive = useApp((s) => Boolean(s.config.immersiveRender))
  const act = new URLSearchParams(location.search).get('act')
  useEffect(() => {
    if (!act) return
    const t1 = window.setTimeout(() => {
      clickByText('渲染')
      if (act === 'full') window.setTimeout(() => clickByText('放大'), 400)
    }, 600)
    return () => window.clearTimeout(t1)
  }, [act])
  return (
    <div style={{ width: 390, padding: 16 }}>
      <div id="flag">immersive={String(immersive)}</div>
      <div id="sizes" />
      <Probe />
      <Markdown content={SAMPLE} live={false} />
    </div>
  )
}

// 只改内存里的 config，不落 localStorage——这是调试页，不能动用户的真实设置
const params = new URLSearchParams(location.search)
useApp.setState({
  config: {
    ...useApp.getState().config,
    immersiveRender: params.get('off') !== '1',
    bubbles: params.get('bubbles') !== '0',
    theme: params.get('theme') === 'dark' ? 'dark' : 'light',
  },
})
createRoot(document.getElementById('root')!).render(<App />)
