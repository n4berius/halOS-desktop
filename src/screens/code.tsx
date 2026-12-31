// Code Mode: a chat about a folder of this computer. The model looks into it by itself, and asks
// before every change and command. Its chats stay on this computer. See src-tauri/src/code.rs.
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks'
import { api, type CodeFolder, type Message, type Offered, type Status, type Where } from '../api'
import { Markdown } from '../markdown'
import { newId } from '../id'
import { answer, type Call, type Tools } from '../talk'
import { Ask, Copy, Logo } from '../ui'

/** A chat that is open or still being answered. It goes on while another one is looked at. */
interface Session {
  list: Message[]
  loaded: boolean
  /** How many files it has changed, which can be put back. */
  changed: number
  /** Changes are made without asking, because the person said so for this chat. */
  always?: boolean
  planning?: boolean
  stop?: () => void
  waits?: { call: Call; answer: (yes: boolean) => void }
  error?: string
  redraw: () => void
}
const sessions = new Map<string, Session>()

/** Ends the replies of chats that are being deleted. */
export const forget = (chats: string[]) => chats.forEach((c) => { sessions.get(c)?.stop?.(); sessions.delete(c) })

export const short = (path: string) => path.replace(/^(\/var)?\/home\/[^/]+(?=\/|$)/, '~').replace(/^\/Users\/[^/]+(?=\/|$)/, '~')

const text = (description: string) => ({ type: 'string', description })
const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[]): Offered =>
  ({ server: 'code', serverName: '', name, description, parameters: { type: 'object', properties, required } })
const path = text('Path from the folder, such as src/main.rs')
const LOOK = [
  tool('list_files', 'Lists the files in the folder, or in a folder of it.', { path }, []),
  tool('search', 'Finds lines that hold a piece of text, as it is written (not a pattern).', { text: text('What to find'), path }, ['text']),
  tool('read_file', 'Reads a text file. A long file is cut in the middle; read it again from a later line.', { path, from_line: { type: 'integer', description: 'The first line to read' } }, ['path']),
]
const CHANGE = [
  tool('edit_file', 'Replaces one piece of a file. old_text must be in it exactly once.', { path, old_text: text('The text to replace, exactly as it is'), new_text: text('What to put there') }, ['path', 'old_text', 'new_text']),
  tool('write_file', 'Makes a file, or replaces all of it.', { path, content: text('The whole file') }, ['path', 'content']),
  tool('run_command', 'Runs a command line in the folder, for at most two minutes.', { command: text('The command line') }, ['command']),
]

const system = (folder: string, planning?: boolean) =>
  `You help with the files in the folder ${folder} on the person's computer. Use the tools to look before you answer or change anything. Paths are from that folder. ` +
  (planning
    ? 'You may only look now: say what you would change, and change nothing.'
    : 'The person is asked before each change and command, and may say no.')

/** One line that says what a tool did. */
function did(t: { name: string; args: string; result: string }) {
  let a: Record<string, string> = {}
  try { a = JSON.parse(t.args) } catch { /* the model wrote something else */ }
  if (t.result.startsWith('It failed') || t.result === 'The person did not allow this.') {
    return (t.result.startsWith('It failed') ? 'Failed: ' : 'Not allowed: ') + t.name + ' ' + (a.path ?? a.command ?? '')
  }
  switch (t.name) {
    case 'list_files': return 'Listed ' + (a.path || 'the folder')
    case 'search': return 'Searched for “' + a.text + '”'
    case 'read_file': return 'Read ' + a.path
    case 'edit_file': return 'Changed ' + a.path
    case 'write_file': return 'Wrote ' + a.path
    case 'run_command': return 'Ran ' + a.command
    default: return 'Used ' + t.name
  }
}

export function CodeChat({ server, status, folder, id, saved, menu, another }: {
  server: Where
  status: Status | null
  folder: CodeFolder
  id: string
  /** Its list of chats changed. */
  saved: () => void
  menu: () => void
  another: () => void
}) {
  const [draft, setDraft] = useState('')
  const [undoing, setUndoing] = useState(false)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const end = useRef<HTMLDivElement>(null)
  let found = sessions.get(id)
  if (!found) {
    found = { list: [], loaded: !folder.chats.some((c) => c.id === id), changed: 0, redraw: () => {} }
    sessions.set(id, found)
  }
  const now = found
  now.redraw = redraw as () => void
  useEffect(() => {
    if (now.loaded) return
    api.codeChat(folder.id, id).then(
      (c) => { now.list = c.messages; now.changed = c.changed; now.loaded = true; now.redraw() },
      (e: Error) => { now.error = e.message; now.redraw() },
    )
  }, [id])
  useLayoutEffect(() => {
    const box = end.current?.parentElement?.parentElement
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight
  })

  const title = (list: Message[]) => (list[0]?.text.replace(/\s+/g, ' ') || 'New chat').slice(0, 80)
  const keep = async () => {
    await api.codeSave(folder.id, id, title(now.list), now.list)
    saved()
  }
  const reply = async () => {
    now.error = undefined
    const me: Message = { role: 'assistant', text: '', thinking: '' }
    const asked = [...now.list]
    let stopped = false
    now.stop = () => { stopped = true; now.redraw() }
    try {
      // The chat is there before the model can change anything: what files held is kept in it.
      await keep()
    } catch (e) {
      now.stop = undefined
      now.error = 'Not sent. ' + (e as Error).message
      return now.redraw()
    }
    if (stopped) { now.stop = undefined; return now.redraw() }
    const tools: Tools = {
      offered: now.planning ? LOOK : [...LOOK, ...CHANGE],
      rounds: 40,
      may: (call) => {
        if (LOOK.includes(call.tool) || (now.always && call.tool.name !== 'run_command')) return Promise.resolve(true)
        return new Promise<boolean>((yes) => {
          now.waits = { call, answer: (ok) => { now.waits = undefined; now.redraw(); yes(ok) } }
          now.redraw()
        })
      },
      run: async (t, args) => {
        const result = await api.codeTool(folder.id, id, t.name, args)
        if (t.name === 'edit_file' || t.name === 'write_file') now.changed = (await api.codeChat(folder.id, id)).changed
        return result
      },
    }
    now.list.push(me)
    const running = answer(asked, { id: newId(), chat: id }, me, () => now.redraw(), system(folder.path, now.planning), tools)
    now.stop = () => { now.waits?.answer(false); void api.codeStop(id); running.stop() }
    now.redraw()
    await running.done
    now.stop = undefined
    now.waits = undefined
    await keep().catch((e: Error) => { now.error = 'This chat isn’t saved. ' + e.message })
    now.redraw()
  }
  const send = () => {
    const said = draft.trim()
    if (!said || now.stop || !now.loaded || !status) return
    now.list.push({ role: 'user', text: said, thinking: '' })
    setDraft('')
    void reply()
  }
  const undo = async () => {
    setUndoing(false)
    try {
      await api.codeUndo(folder.id, id)
      now.changed = 0
      // Told with the reply before it, so that the model knows and the turns still take turns.
      const last = now.list.at(-1)
      if (last) last.text += '\n\n*The person undid the changes: the files are as they were before.*'
      await keep()
    } catch (e) { now.error = (e as Error).message }
    now.redraw()
  }

  const busy = !!now.stop
  const running = !!status?.running
  // A rough count, four characters to a token.
  const used = status?.context
    ? Math.min(100, Math.round(now.list.reduce((n, m) => n + m.text.length + (m.tools ?? []).reduce((s, t) => s + t.args.length + t.result.length, 0), 0) / 4 / status.context * 100))
    : null
  return (
    <main>
      <header class="row">
        <button type="button" class="b menu" aria-label="Chats" onClick={menu}>☰</button>
        <div class="fill">
          <h1>{title(now.list)}</h1>
          <div class="mut state"><span class={running ? 'dot on' : 'dot'} />{server.hostname} · {!status ? 'not connected' : status.model ? status.model + (running ? '' : ' (not running)') : 'no model chosen'} · {short(folder.path)}</div>
        </div>
        {now.changed > 0 && <button type="button" class="b" disabled={busy} onClick={() => setUndoing(true)}>Undo changes</button>}
        <button type="button" class="b" aria-label="New chat in this folder" onClick={another}>+</button>
      </header>
      {now.error && <p class="err bar" role="alert">{now.error}</p>}
      <div class="log">
        <div class="column">
          {!now.list.length && now.loaded && <div class="hello"><Logo /><p class="mut">{running ? 'Ask about the files in ' + short(folder.path) + ', or ask for a change.' : 'A model has to run on halOS before you can chat.'}</p></div>}
          {now.list.map((m, i) => m.role === 'user'
            ? <div key={i} class="you">{m.text}</div>
            : (
              <div key={i} class="it">
                {m.thinking && <details><summary class="mut">Thinking</summary><div class="mut pre">{m.thinking}</div></details>}
                {m.tools?.map((t, n) => <details key={n}><summary class="mut">{did(t)}</summary><div class="mut pre">{t.args + '\n\n' + t.result}</div></details>)}
                {m.text ? <Markdown text={m.text} /> : busy && i === now.list.length - 1 && !now.waits && <p class="mut">Working</p>}
                {now.waits && i === now.list.length - 1 && <Allow session={now} />}
                {m.error && <p class="err">{m.error}</p>}
                {m.stopped && <p class="mut">Stopped.</p>}
                {m.cut && <p class="mut">The reply reached its longest length.</p>}
                {!(busy && i === now.list.length - 1) && m.text && <div class="row"><Copy text={m.text} /></div>}
              </div>
            ))}
          <div ref={end} />
        </div>
      </div>
      <div class="row under">
        <select aria-label="What the model may do" value={now.planning ? 'plan' : 'ask'} disabled={busy} onChange={(e) => { now.planning = e.currentTarget.value === 'plan'; now.always = false; now.redraw() }}>
          <option value="ask">Ask before changes</option>
          <option value="plan">Only look and plan</option>
        </select>
        {now.always && <button type="button" class="b" onClick={() => { now.always = false; now.redraw() }}>Ask again before changes</button>}
        <span class="fill" />
        {used !== null && <span class="mut">Context {used}%</span>}
      </div>
      <form class="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
        <textarea
          rows={1} value={draft} placeholder="Write a message" aria-label="Message"
          onInput={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send() }
            if (e.key === 'Escape') now.stop?.()
          }}
        />
        {busy
          ? <button type="button" class="b p" onClick={() => now.stop?.()}>Stop</button>
          : <button class="b p" disabled={!draft.trim() || !status || !now.loaded}>Send</button>}
      </form>
      {undoing && (
        <Ask title="Undo changes?" ok="Undo" cancel={() => setUndoing(false)} run={() => void undo()}>
          <p class="mut">{now.changed === 1 ? 'One file goes' : now.changed + ' files go'} back to how it was before this chat changed it, also if you edited it since. What commands did stays.</p>
        </Ask>
      )}
    </main>
  )
}

/** The lines that would go and come. All of them: nothing is changed that wasn't shown. */
const Lines = ({ sign, of }: { sign: '-' | '+'; of: string }) => <>{of.split('\n').map((l, i) => <div key={i} class={sign === '-' ? 'gone' : 'come'}>{sign + ' ' + l}</div>)}</>

function Allow({ session }: { session: Session }) {
  const { call, answer } = session.waits!
  const a = JSON.parse(call.args)
  const command = call.tool.name === 'run_command'
  const edit = call.tool.name === 'edit_file'
  return (
    <section class="card" role="alertdialog" aria-label="Allow?">
      <h3>{command ? 'Run this command?' : (edit ? 'Change ' : 'Write ') + a.path + '?'}</h3>
      <div class="diff">
        {command ? String(a.command ?? '') : <>{edit && <Lines sign="-" of={String(a.old_text ?? '')} />}<Lines sign="+" of={String((edit ? a.new_text : a.content) ?? '')} /></>}
      </div>
      <div class="row wrap end">
        <button type="button" class="b" onClick={() => answer(false)}>Don’t</button>
        {!command && <button type="button" class="b" onClick={() => { session.always = true; answer(true) }}>Always in this chat: changes</button>}
        <button type="button" class="b p" onClick={() => answer(true)}>{command ? 'Run it' : edit ? 'Change it' : 'Write it'}</button>
      </div>
    </section>
  )
}
