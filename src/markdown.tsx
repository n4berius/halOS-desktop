// Light Markdown for replies, as halOS's web page has it (ui/src/markdown.tsx there). It builds
// elements, never HTML text, so a reply cannot add markup of its own.
import type { ComponentChildren, JSX } from 'preact'
import { pieces, type Piece } from './inline'
import { Copy } from './ui'
import { Chart } from './chart'
import { cells, chartOf, tableAt } from './chartdata'

const show = (p: Piece): ComponentChildren =>
  typeof p === 'string' ? p
    : p.kind === 'code' ? <code>{p.text}</code>
      // The window goes nowhere else, so a link is its words and its address, to copy.
      : p.kind === 'link' ? <span>{p.text}{p.text !== p.to && <span class="mut"> ({p.to})</span>}</span>
        : p.kind === 'bold' ? <b>{p.inside.map(show)}</b>
          : <em>{p.inside.map(show)}</em>
const inline = (text: string): ComponentChildren[] => pieces(text).map(show)
const lines = (l: string[]) => l.flatMap((x, i) => (i ? [<br />, ...inline(x)] : inline(x)))

const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const FENCE = /^\s*(```+|~~~+)\s*([\w+#.-]*)/

function list(src: string[]): JSX.Element {
  const [, indent, mark] = src[0].match(ITEM)!
  const items: { text: string[]; sub: string[] }[] = []
  for (const l of src) {
    const m = l.match(ITEM)
    const item = items.at(-1)
    if (m && (m[1].length <= indent.length || !item)) items.push({ text: [m[3]], sub: [] })
    else if (item && (m || item.sub.length)) item.sub.push(l)
    else item?.text.push(l.trim())
  }
  const li = items.map((i) => <li>{lines(i.text)}{i.sub.length > 0 && list(i.sub)}</li>)
  return /\d/.test(mark) ? <ol start={parseInt(mark)}>{li}</ol> : <ul>{li}</ul>
}

/** `writing`: the reply isn't whole yet. */
export function Markdown({ text, writing }: { text: string; writing?: boolean }) {
  const src = text.replace(/\r/g, '').split('\n')
  const out: ComponentChildren[] = []
  let i = 0
  while (i < src.length) {
    const l = src[i]
    const fence = l.match(FENCE)
    if (fence) {
      const code: string[] = []
      i++
      while (i < src.length && !src[i].trim().startsWith(fence[1])) code.push(src[i++])
      const whole = i < src.length
      i++
      const body = code.join('\n')
      const chart = fence[2] === 'chart' ? chartOf(body) : null
      if (chart) out.push(<Chart c={chart} />)
      else if (fence[2] === 'chart' && !whole && writing) out.push(<p class="mut">Drawing a chart</p>)
      else out.push(<div class="codeblock"><div class="row"><span class="fill">{fence[2]}</span><Copy text={body} /></div><pre tabIndex={0}><code>{body}</code></pre></div>)
    } else if (tableAt(src, i)) {
      const head = cells(l)!, rows: string[][] = []
      for (i += 2; i < src.length && cells(src[i]); i++) rows.push(cells(src[i])!)
      out.push(<div class="scroll"><table><thead><tr>{head.map((c) => <th>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r) => <tr>{head.map((_, n) => <td>{inline(r[n] ?? '')}</td>)}</tr>)}</tbody></table></div>)
    } else if (!l.trim()) i++
    else if (/^#{1,6}\s/.test(l)) { out.push(<h3>{inline(l.replace(/^#+\s*/, '').replace(/\s#+$/, ''))}</h3>); i++ }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) i++
    else if (ITEM.test(l)) {
      const part: string[] = []
      while (i < src.length && !FENCE.test(src[i]) && !tableAt(src, i)) {
        // A blank line ends the list, unless another item follows it.
        if (!src[i].trim()) { if (ITEM.test(src[i + 1] ?? '')) { i++; continue } break }
        part.push(src[i++])
      }
      out.push(list(part))
    } else {
      const part: string[] = []
      while (i < src.length && src[i].trim() && !FENCE.test(src[i]) && !ITEM.test(src[i]) && !/^#{1,6}\s/.test(src[i]) && !tableAt(src, i)) part.push(src[i++])
      out.push(<p>{lines(part)}</p>)
    }
  }
  return <div class="md">{out}</div>
}
