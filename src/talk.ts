// One reply of the model: what is sent to it, and how its answer is put together.
import { api, type Message, type Named, type Project } from './api'

type Sent = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

/** The content of a message as the model takes it. A chat from the web page may hold pictures and
 * files, which go along. */
export function content(m: Message): string | Sent[] {
  const all = [...(m.files ?? []).flatMap((f) => f.parts), ...(m.images ?? []).map((image) => ({ image }))]
  if (!all.length) return m.text
  const sent: Sent[] = all.map((p) => ('text' in p ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: p.image } }))
  if (m.text) sent.push({ type: 'text', text: m.text })
  return sent.every((s) => s.type === 'text') ? sent.map((s) => (s as { text: string }).text).join('\n\n') : sent
}

/** Adds one line of the event stream to the reply. Throws when the line says the engine failed. */
export function take(reply: Message, line: string) {
  if (!line.startsWith('data:')) return
  const data = line.slice(5).trim()
  if (!data || data === '[DONE]') return
  const d = JSON.parse(data)
  if (d.error) throw new Error(d.error.message ?? (typeof d.error === 'string' ? d.error : 'The engine stopped with an error.'))
  const c = d.choices?.[0]
  if (c?.delta?.reasoning_content) reply.thinking += c.delta.reasoning_content
  if (c?.delta?.content) reply.text += c.delta.content
  if (c?.finish_reason === 'length') reply.cut = true
}

/** What a project tells the model before its chats. Empty when it has nothing to say. */
export function preamble(p: Project): string {
  const files = p.files.map((f) => '<file name=' + JSON.stringify(f.name) + '>\n' + f.text + '\n</file>')
  return [p.instructions.trim(), files.length ? 'Files of this project:' : '', ...files].filter(Boolean).join('\n\n')
}

let number = 0

/** Has the model answer `list`, writing into `reply` and calling `changed` as it grows. Without a
 * list, takes up the reply of that name that halOS went on writing. `stop` ends it; `done`
 * resolves when nothing more will come. */
export function answer(list: Message[] | null, name: Named, reply: Message, changed: () => void, system = '') {
  const mine = ++number
  const said = list && list.filter((m) => m.text || m.images || m.files).map((m) => ({ role: m.role, content: content(m) }))
  const messages = said && (system ? [{ role: 'system', content: system }, ...said] : said)
  let finish: () => void = () => {}
  let over = false
  const done = new Promise<void>((resolve) => { finish = resolve })
  const end = (error?: string) => {
    if (over) return
    over = true
    if (error) reply.error = error
    else if (!reply.text && !reply.thinking && !reply.stopped) reply.error = 'The model sent an empty reply.'
    changed()
    finish()
  }
  const stop = () => {
    if (over) return
    reply.stopped = true
    void api.stop(mine)
    end()
  }
  api.send(mine, name, messages, (piece) => {
    if (over) return
    if ('again' in piece) {
      Object.assign(reply, { text: '', thinking: '', cut: undefined })
      return changed()
    }
    if ('end' in piece) return end(piece.end ?? undefined)
    try {
      take(reply, piece.line)
      changed()
    } catch (e) {
      void api.stop(mine)
      end((e as Error).message)
    }
  }).catch((e: Error) => end(e.message))
  return { stop, done }
}
