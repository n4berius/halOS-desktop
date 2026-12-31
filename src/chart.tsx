// A chart in a reply, drawn here: no script or picture comes from the model or the network. The
// colours are halOS's chart colours (--s1 to --s4).
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ticks, type ChartData } from './chartdata'

const num = (v: number) => v.toLocaleString('en', { maximumFractionDigits: 3 })
/** Short numbers for the axis, such as 1.2M. */
const short = (v: number) => v.toLocaleString('en', { notation: 'compact', maximumFractionDigits: 2 })
const cut = (s: string, most: number) => (s.length > most ? s.slice(0, most - 1) + '…' : s)

export function Chart({ c }: { c: ChartData }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <figure class="viz">
      <div class="row">
        <figcaption class="fill"><b>{c.title || 'Chart'}</b>{c.unit && <span class="mut"> · {c.unit}</span>}</figcaption>
        <button type="button" class="b" onClick={() => setAsTable(!asTable)}>{asTable ? 'Chart' : 'Numbers'}</button>
      </div>
      {asTable ? <Numbers c={c} /> : c.type === 'pie' ? <Pie c={c} /> : <Plot c={c} />}
    </figure>
  )
}

const Numbers = ({ c }: { c: ChartData }) => (
  <div class="scroll">
    <table>
      <thead><tr><th />{c.series.map((s) => <th>{s.name || c.unit || 'Value'}</th>)}</tr></thead>
      <tbody>{c.labels.map((l, i) => <tr><th>{l}</th>{c.series.map((s) => <td>{num(s.values[i])}</td>)}</tr>)}</tbody>
    </table>
  </div>
)

function Pie({ c }: { c: ChartData }) {
  const values = c.series[0].values
  const total = values.reduce((a, b) => a + b, 0)
  const unit = c.unit ? ' ' + c.unit : ''
  const at = (angle: number, r: number) => `${Math.cos(angle) * r} ${Math.sin(angle) * r}`
  let turned = -Math.PI / 2
  return (
    <div class="pie">
      <svg width="150" height="150" viewBox="-75 -75 150 150" role="img" aria-label={c.title || 'Chart'}>
        {values.map((v, i) => {
          const from = turned
          turned += (v / total) * Math.PI * 2
          if (!v) return null
          // A whole circle can't be one arc.
          const to = Math.min(turned, from + Math.PI * 2 - .001), big = to - from > Math.PI ? 1 : 0
          return <path class={'f' + i} d={`M${at(from, 72)}A72 72 0 ${big} 1 ${at(to, 72)}L${at(to, 44)}A44 44 0 ${big} 0 ${at(from, 44)}Z`}><title>{c.labels[i]}: {num(v)}{unit}</title></path>
        })}
      </svg>
      <ul class="key col">{c.labels.map((l, i) => <li><i class={'f' + i} /><span class="fill">{l}</span><b>{num(values[i])}{unit}</b><span class="mut">{Math.round((values[i] / total) * 100)}%</span></li>)}</ul>
    </div>
  )
}

/** Bars or lines over one axis. */
function Plot({ c }: { c: ChartData }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [at, setAt] = useState<number | null>(null)
  useLayoutEffect(() => {
    const measure = () => setWidth(box.current!.clientWidth)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [])
  const many = c.series.length > 1
  const marks = ticks(c.series.flatMap((s) => s.values))
  const top = marks.at(-1)!, bottom = marks[0]
  const H = 190, R = 8, T = 18, B = 22
  const L = Math.max(...marks.map((m) => short(m).length)) * 7 + 12
  const y = (v: number) => T + ((H - T - B) * (top - v)) / (top - bottom)
  const slot = Math.max(0, width - L - R) / c.labels.length
  const x = (i: number) => L + slot * (i + .5)
  const gap = slot > 12 * c.series.length ? 2 : 0
  const bar = Math.max(1, Math.min(26, (slot * .8 - (c.series.length - 1) * gap) / c.series.length))
  // Not every name fits under a narrow chart.
  const longest = Math.min(10, Math.max(...c.labels.map((l) => l.length)))
  const every = Math.ceil((longest * 6.5 + 8) / (slot || 1))
  const point = (e: PointerEvent & { currentTarget: SVGSVGElement }) => {
    const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - L) / slot)
    setAt(i >= 0 && i < c.labels.length ? i : null)
  }
  /** A bar from zero, rounded at its end. */
  const column = (left: number, v: number) => {
    const h = Math.abs(y(v) - y(0)), r = Math.min(4, h, bar / 2), s = v < 0 ? -1 : 1
    return `M${left} ${y(0)}v${-s * (h - r)}q0 ${-s * r} ${r} ${-s * r}h${bar - 2 * r}q${r} 0 ${r} ${s * r}v${s * (h - r)}Z`
  }
  return (
    <>
      {many && <ul class="key">{c.series.map((s, i) => <li><i class={'f' + i} />{s.name || 'Series ' + (i + 1)}</li>)}</ul>}
      <div ref={box} class="plot" onPointerLeave={(e) => { if (e.pointerType === 'mouse') setAt(null) }}>
        {width > 0 && (
          <svg width={width} height={H} role="img" aria-label={c.title || 'Chart'} onPointerMove={point} onPointerDown={point}>
            {marks.map((m) => <g><line class={m === 0 ? 'axis' : 'grid'} x1={L} x2={width - R} y1={y(m)} y2={y(m)} /><text x={L - 6} y={y(m) + 4} text-anchor="end">{short(m)}</text></g>)}
            {at !== null && <rect class="hover" x={x(at) - slot / 2} y={T} width={slot} height={H - T - B} />}
            {c.labels.map((l, i) => i % every === 0 && <text x={Math.min(x(i), width - cut(l, 10).length * 3.5)} y={H - 6} text-anchor="middle">{cut(l, 10)}</text>)}
            {c.type === 'bar'
              ? c.series.map((s, n) => s.values.map((v, i) => <path class={'f' + n} d={column(x(i) - (c.series.length * bar + (c.series.length - 1) * gap) / 2 + n * (bar + gap), v)} />))
              : c.series.map((s, n) => (
                <g>
                  <polyline class={'s' + n} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
                  {s.values.map((v, i) => <circle class={'f' + n + ' ring'} cx={x(i)} cy={y(v)} r={4} />)}
                </g>
              ))}
            {!many && c.type === 'bar' && c.labels.length <= 8 && c.series[0].values.every((v) => v >= 0 && short(v).length * 7 < slot) &&
              c.series[0].values.map((v, i) => <text class="value" x={x(i)} y={y(v) - 4} text-anchor="middle">{short(v)}</text>)}
          </svg>
        )}
        {at !== null && (
          // Beside the column it is about, so that it hides none of it.
          <div class="tip" style={{ left: Math.max(0, x(at) + slot / 2 + 150 <= width ? x(at) + slot / 2 : x(at) - slot / 2 - 150) + 'px' }}>
            <b>{c.labels[at]}</b>
            {c.series.map((s, i) => <div><i class={'f' + i} />{many && s.name + ' '}{num(s.values[at])}{c.unit && ' ' + c.unit}</div>)}
          </div>
        )}
      </div>
    </>
  )
}
