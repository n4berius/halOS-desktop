// One reply of the model: what is sent to it, and how its answer is put together.
import { api, type Message, type Named, type Offered, type Project } from './api'
import { newId } from './id'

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

/** A tool the model asks to run. `args` is its JSON, as the model wrote it. */
export interface Call { id: string; tool: Offered; args: string }
export interface Tools {
  offered: Offered[]
  /** Asks the person. False: they said no. */
  may: (call: Call) => Promise<boolean>
  /** Runs one, if it isn't a tool of a project. */
  run?: (tool: Offered, args: unknown) => Promise<string>
  /** How often the model may come back for more. */
  rounds?: number
}
/** As the model knows a tool: two servers may have tools of one name. */
const known = (t: Offered, i: number) => t.server === 'code' ? t.name : ('t' + i + '_' + t.name.replace(/[^A-Za-z0-9_-]/g, '_')).slice(0, 64)
/** A model that goes on asking for tools is stopped here. */
const MOST_ROUNDS = 10

/** The pieces of the calls in one line of the event stream, added to what came before. */
export function calls(found: { id: string; name: string; args: string }[], line: string) {
  if (!line.startsWith('data:') || !line.includes('"tool_calls"')) return
  for (const c of JSON.parse(line.slice(5)).choices?.[0]?.delta?.tool_calls ?? []) {
    const call = (found[c.index ?? 0] ??= { id: '', name: '', args: '' })
    call.id ||= c.id ?? ''
    call.name ||= c.function?.name ?? ''
    call.args += c.function?.arguments ?? ''
  }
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
 * list, takes up the reply of that name that halOS went on writing. With `tools`, runs what the
 * model asks for, once the person allows it, and lets it go on. `stop` ends it; `done` resolves
 * when nothing more will come. */
export function answer(list: Message[] | null, name: Named, reply: Message, changed: () => void, system = '', tools?: Tools) {
  const said = list && list.filter((m) => m.text || m.images || m.files).map((m) => ({ role: m.role, content: content(m) }))
  const messages: unknown[] | null = said && (system ? [{ role: 'system', content: system }, ...said] : said)
  const offered = tools?.offered.map((t, i) => ({ type: 'function', function: { name: known(t, i), description: t.description ?? '', parameters: t.parameters } })) ?? null
  let finish: () => void = () => {}
  let over = false
  let mine = 0
  const done = new Promise<void>((resolve) => { finish = resolve })
  const end = (error?: string) => {
    if (over) return
    over = true
    if (error) reply.error = error
    else if (!reply.text && !reply.thinking && !reply.tools && !reply.stopped) reply.error = 'The model sent an empty reply.'
    changed()
    finish()
  }
  const stop = () => {
    if (over) return
    reply.stopped = true
    void api.stop(mine)
    end()
  }
  /** One request to the model. Resolves with the tools it asks for. */
  const turn = (sent: unknown[] | null, id: string) => new Promise<{ id: string; name: string; args: string }[]>((resolve) => {
    mine = ++number
    const found: { id: string; name: string; args: string }[] = []
    const before = { text: reply.text, thinking: reply.thinking }
    api.send(mine, { id, chat: name.chat }, sent, offered, (piece) => {
      if (over) return
      if ('again' in piece) {
        found.length = 0
        Object.assign(reply, { ...before, cut: undefined })
        return changed()
      }
      if ('end' in piece) {
        if (piece.end) end(piece.end)
        return resolve(found.filter(Boolean))
      }
      try {
        take(reply, piece.line)
        calls(found, piece.line)
        changed()
      } catch (e) {
        void api.stop(mine)
        end((e as Error).message)
        resolve([])
      }
    }).catch((e: Error) => { end(e.message); resolve([]) })
  })
  const run = async () => {
    let sent = messages
    let id = name.id
    for (let round = 0; ; round++) {
      const spoken = reply.text.length
      const asked = await turn(sent, id)
      if (over || !asked.length || !tools || !sent) return end()
      if (round === (tools.rounds ?? MOST_ROUNDS)) return end('The model kept asking for tools, so it was stopped.')
      const results: unknown[] = []
      for (const [n, c] of asked.entries()) {
        const tool = tools.offered.find((t, i) => known(t, i) === c.name)
        const call = { id: c.id || 'call_' + round + '_' + n, args: c.args || '{}' }
        let result: string
        try {
          if (!tool) throw new Error('There is no such tool.')
          const args = JSON.parse(call.args)
          if (!(await tools.may({ ...call, tool }))) result = 'The person did not allow this.'
          else if (over) return
          else result = await (tools.run ? tools.run(tool, args) : api.useTool(tool.server, tool.name, args))
        } catch (e) {
          result = 'It failed: ' + (e as Error).message
        }
        if (over) return
        ;(reply.tools ??= []).push({ server: tool?.serverName ?? '', name: tool?.name ?? c.name, args: call.args, result })
        changed()
        results.push({ role: 'tool', tool_call_id: call.id, content: result })
        asked[n] = { ...c, ...call }
      }
      sent = [
        ...sent,
        { role: 'assistant', content: reply.text.slice(spoken), tool_calls: asked.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) },
        ...results,
      ]
      if (reply.text) reply.text += '\n\n'
      id = newId()
    }
  }
  void run()
  return { stop, done }
}
