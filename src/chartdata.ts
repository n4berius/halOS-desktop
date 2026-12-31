// The chart a model writes: a small block of JSON in a reply, marked "chart". No elements here, so
// that tests/chart.mjs can try it without a window. The block is the model's text: only numbers and
// names are taken from it.

export interface ChartData {
  type: 'bar' | 'line' | 'pie'
  title: string
  unit: string
  labels: string[]
  series: { name: string; values: number[] }[]
}

/** What the model is told, ahead of each chat. halOS's web page shows such a block as code. */
export const CHART_HINT = `This app draws charts. Only when the person asks for a chart, or gives numbers to compare, add a code block that starts with \`\`\`chart (not \`\`\`json), holding JSON like these:

\`\`\`chart
{"type": "bar", "title": "Sales", "unit": "EUR", "labels": ["Jan", "Feb"], "series": [{"name": "2025", "values": [10, 12]}, {"name": "2026", "values": [14, 9]}]}
\`\`\`

\`\`\`chart
{"type": "pie", "title": "Budget", "labels": ["Rent", "Food"], "series": [{"values": [900, 300]}]}
\`\`\`

"type" is "bar", "line" or "pie". Every series has as many numbers as there are labels. Use plain numbers, and never make numbers up. For a table, write a Markdown table. For anything else, answer in plain text without a chart.`

const MOST_SERIES = 4
const MOST_LABELS = 40

const word = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 80) : '')

/** None: the block isn't a chart that can be drawn truthfully, and is shown as code. */
export function chartOf(text: string): ChartData | null {
  let c
  try { c = JSON.parse(text) } catch { return null }
  if (!c || !['bar', 'line', 'pie'].includes(c.type) || !Array.isArray(c.series) || !c.series.length) return null
  let type: ChartData['type'] = c.type
  let { labels, series } = c
  // Small models often write a pie as one series for each slice.
  if (type === 'pie' && !labels && series.every((s: any) => s?.values?.length === 1)) {
    labels = series.map((s: any) => s.name)
    series = [{ values: series.map((s: any) => s.values[0]) }]
  }
  if (!Array.isArray(labels) || !labels.length || labels.length > MOST_LABELS || series.length > MOST_SERIES) return null
  if (!series.every((s: any) => Array.isArray(s?.values) && s.values.length === labels.length && s.values.every((v: unknown) => Number.isFinite(v) && Math.abs(v as number) < 1e15))) return null
  if (type === 'pie') {
    const values: number[] = series[0].values
    if (series.length > 1 || values.some((v) => v < 0) || !values.some((v) => v > 0)) return null
    // More slices than colours are easier to read as bars.
    if (labels.length > MOST_SERIES) type = 'bar'
  }
  return {
    type, title: word(c.title), unit: word(c.unit), labels: labels.map(word),
    series: series.map((s: any) => ({ name: word(s.name), values: [...s.values] })),
  }
}

/** The cells of one line of a Markdown table, or none. */
export function cells(line: string): string[] | null {
  const t = line.trim()
  if (t.length < 2 || !t.startsWith('|') || !t.endsWith('|')) return null
  return t.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim())
}

/** Whether a table starts here: a line of names, and a line of dashes under it. */
export const tableAt = (lines: string[], i: number) => !!cells(lines[i]) && !!cells(lines[i + 1] ?? '')?.every((c) => /^:?-+:?$/.test(c))

/** The steps of the value axis: round numbers from at or below the lowest to at or above the highest, with zero. */
export function ticks(values: number[]): number[] {
  const hi = Math.max(0, ...values), lo = Math.min(0, ...values)
  const rough = (hi - lo) / 4 || 1
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((m) => m >= rough)!
  const first = Math.floor(lo / step), last = Math.max(Math.ceil(hi / step), first + 1)
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)))
}
