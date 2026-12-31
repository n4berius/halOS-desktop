// The chat, with the earlier ones beside it, or behind a button on a narrow screen. halOS keeps
// them, so they are the same as on its web page.
import { Fragment } from 'preact'
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks'
import { api, type CodeFolder, type Message, type ProjectName, type SavedChat, type Status, type Where } from '../api'
import { CHART_HINT } from '../chartdata'
import { Markdown } from '../markdown'
import { newId } from '../id'
import { answer, preamble, type Call, type Tools } from '../talk'
import { Ask, Copy, Logo } from '../ui'
import { CodeChat, forget, short } from './code'
import { ProjectPage } from './project'

interface Open {
  id: string
  list: Message[]
  project?: string
  stop?: () => void
  /** A tool that waits for the person's yes. */
  waits?: { call: Call; answer: (yes: boolean) => void }
  /** Tools they allowed for the rest of this chat. */
  allowed?: Set<string>
}
const fresh = (project?: string): Open => ({ id: '', list: [], project })
const titleOf = (list: Message[]) => (list[0]?.text.replace(/\s+/g, ' ') || 'A picture').slice(0, 80)

export function Chat({ server, signOut }: { server: Where; signOut: () => Promise<void> }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [chats, setChats] = useState<SavedChat[]>([])
  /** None: halOS is older than projects, or didn't answer yet. */
  const [projects, setProjects] = useState<ProjectName[] | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  /** None: a phone, which has no Code Mode. */
  const [folders, setFolders] = useState<CodeFolder[] | null>(null)
  /** The folder and chat of Code Mode that is on the screen. */
  const [code, setCode] = useState<{ folder: string; chat: string } | null>(null)
  const [closing, setClosing] = useState<{ folder: CodeFolder; chat?: CodeFolder['chats'][number] } | null>(null)
  const [draft, setDraft] = useState('')
  const [drawer, setDrawer] = useState(false)
  const [asking, setAsking] = useState<SavedChat | 'out' | null>(null)
  const [error, setError] = useState('')
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const open = useRef<Open>(fresh())
  const end = useRef<HTMLDivElement>(null)
  const now = open.current

  const load = () => {
    api.status().then((s) => { setStatus(s); setError('') }, (e: Error) => { setStatus(null); setError(e.message) })
    api.chats().then(setChats, () => {})
    api.projects().then(setProjects, () => {})
  }
  const loadFolders = () => api.codeFolders().then(setFolders, () => {})
  useEffect(() => {
    load()
    void loadFolders()
    const again = setInterval(load, 15000)
    return () => clearInterval(again)
  }, [])
  // Stays at the newest words, unless the reader scrolled up.
  useLayoutEffect(() => {
    const box = end.current?.parentElement?.parentElement
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight
  })

  // A phone drops the connections of an app that isn't in front.
  useEffect(() => {
    let hidden = 0
    const seen = () => {
      if (document.hidden) hidden = Date.now()
      else if (hidden && Date.now() - hidden > 5000) void api.wake()
    }
    const online = () => void api.wake()
    document.addEventListener('visibilitychange', seen)
    addEventListener('online', online)
    return () => { document.removeEventListener('visibilitychange', seen); removeEventListener('online', online) }
  }, [])
  // The reply that halOS went on writing while the app was closed.
  const resumed = useRef(false)
  useEffect(() => {
    if (!status || resumed.current) return
    resumed.current = true
    void (async () => {
      const last = (await api.waiting()).at(-1)
      if (!last) return
      const { messages } = await api.chat(last.chat)
      // Not if it is saved already, or something else was started meanwhile.
      if (messages.at(-1)?.role !== 'user' || open.current.list.length) return
      open.current = { id: last.chat, list: messages }
      await reply(last.id)
    })().catch(() => {})
  }, [status])
  /** A reply can end after another chat was opened: it is kept with its own. */
  const keep = async (chat: Open) => {
    if (!status) return
    try {
      await api.save(chat.id, titleOf(chat.list), chat.list, status.user.name, chat.project)
      setChats(await api.chats())
    } catch (e) {
      setError('This chat isn’t saved. ' + (e as Error).message)
    }
  }
  // `taken`: the name of a reply that halOS has, which is taken up and not asked for.
  const reply = async (taken?: string) => {
    const chat = open.current
    chat.id ||= newId()
    const me: Message = { role: 'assistant', text: '', thinking: '' }
    const asked = [...chat.list]
    // The project as it is now, so that a change made on another device counts.
    let system = CHART_HINT
    let tools: Tools | undefined
    if (chat.project && !taken && projects?.some((p) => p.id === chat.project)) {
      try {
        system = [CHART_HINT, preamble(await api.project(chat.project))].filter(Boolean).join('\n\n')
        const offered = await api.projectTools(chat.project)
        if (offered.length) {
          tools = {
            offered,
            may: (call) => chat.allowed?.has(call.tool.server + '/' + call.tool.name) ? Promise.resolve(true) : new Promise<boolean>((yes) => {
              chat.waits = { call, answer: (ok) => { chat.waits = undefined; redraw(0); yes(ok) } }
              redraw(0)
            }),
          }
        }
      } catch (e) {
        setError('Not sent. ' + (e as Error).message)
        return redraw(0)
      }
    }
    // The question is kept before the reply, so that the chat is there if the app closes.
    const question = taken ? undefined : keep({ id: chat.id, list: asked })
    chat.list.push(me)
    const running = answer(taken ? null : asked, { id: taken ?? newId(), chat: chat.id }, me, redraw as () => void, system, tools)
    chat.stop = () => { chat.waits?.answer(false); running.stop() }
    redraw(0)
    await running.done
    await question
    chat.stop = undefined
    chat.waits = undefined
    // halOS's web page may have taken the reply up and saved it first.
    if (me.error) {
      const saved = await api.chat(chat.id).then((c) => c.messages, () => [])
      if (saved.length === chat.list.length && saved.at(-1)?.role === 'assistant') chat.list = saved
    }
    redraw(0)
    await keep(chat)
  }
  const send = () => {
    const text = draft.trim()
    if (!text || open.current.stop || !status) return
    open.current.list.push({ role: 'user', text, thinking: '' })
    setDraft('')
    void reply()
  }
  const again = () => { open.current.list.pop(); void reply() }
  const show = async (c: SavedChat) => {
    setDrawer(false)
    setCode(null)
    if (c.id === open.current.id) return
    try {
      const { messages } = await api.chat(c.id)
      open.current = { id: c.id, list: messages, project: c.project }
      redraw(0)
    } catch (e) { setError((e as Error).message) }
  }
  const startNew = (project?: string) => { open.current = fresh(project); setCode(null); setDrawer(false); redraw(0) }
  const showCode = (folder: CodeFolder, chat = folder.chats[0]?.id ?? newId()) => { setCode({ folder: folder.id, chat }); setDrawer(false) }
  const openFolder = async () => {
    try {
      const id = await api.codeOpen(newId())
      if (!id) return
      const all = await api.codeFolders()
      setFolders(all)
      const folder = all.find((f) => f.id === id)
      if (folder) showCode(folder)
    } catch (e) { setError((e as Error).message) }
  }
  const close = async () => {
    const { folder, chat } = closing!
    setClosing(null)
    try {
      forget(chat ? [chat.id] : [...folder.chats.map((c) => c.id), ...(code?.folder === folder.id ? [code.chat] : [])])
      if (chat) await api.codeDelete(folder.id, chat.id)
      else await api.codeClose(folder.id)
      if (code && (chat ? code.chat === chat.id : code.folder === folder.id)) setCode(null)
      await loadFolders()
    } catch (e) { setError((e as Error).message) }
  }
  const makeProject = async () => {
    const name = naming?.trim()
    if (!name || !status) return
    setNaming(null)
    const id = newId()
    try {
      await api.saveProject(id, { name, instructions: '', files: [] }, status.user.name)
      setProjects(await api.projects())
      startNew(id)
    } catch (e) { setError((e as Error).message) }
  }
  const remove = async (c: SavedChat) => {
    setAsking(null)
    try {
      await api.remove(c.id)
      if (c.id === open.current.id) { open.current.stop?.(); startNew() }
      setChats(await api.chats())
    } catch (e) { setError((e as Error).message) }
  }

  const folder = folders?.find((f) => f.id === code?.folder)
  const busy = !!now.stop
  const running = !!status?.running
  // A chat of a project that is gone is a chat like any other.
  const project = projects?.find((p) => p.id === now.project)
  const loose = chats.filter((c) => !projects?.some((p) => p.id === c.project))
  const row = (c: SavedChat, inside?: boolean) => (
    <div key={c.id} class={(!code && c.id === now.id ? 'item on' : 'item') + (inside ? ' inside' : '')}>
      <button type="button" class="title" onClick={() => show(c)}>{c.title}</button>
      <button type="button" class="x" aria-label={'Delete ' + c.title} onClick={() => setAsking(c)}>×</button>
    </div>
  )
  return (
    <div class="chat">
      <aside class={drawer ? 'side open' : 'side'}>
        <div class="row brand"><Logo size={24} /><b>halOS</b></div>
        <button type="button" class="b wide" onClick={() => startNew()}>New chat</button>
        <nav aria-label="Projects and chats">
          {folders && <div class="lab">Code</div>}
          {folders?.map((f) => (
            <Fragment key={f.id}>
              <div class={f.id === folder?.id ? 'item on' : 'item'}>
                <button type="button" class="title" title={f.path} onClick={() => showCode(f)}>{short(f.path)}</button>
                <button type="button" class="x" aria-label={'Close ' + short(f.path)} onClick={() => setClosing({ folder: f })}>×</button>
              </div>
              {f.id === folder?.id && f.chats.map((h) => (
                <div key={h.id} class={h.id === code!.chat ? 'item on inside' : 'item inside'}>
                  <button type="button" class="title" onClick={() => showCode(f, h.id)}>{h.title}</button>
                  <button type="button" class="x" aria-label={'Delete ' + h.title} onClick={() => setClosing({ folder: f, chat: h })}>×</button>
                </div>
              ))}
            </Fragment>
          ))}
          {folders && <button type="button" class="add" onClick={() => void openFolder()}>+ Open a folder</button>}
          {projects && <div class="lab">Projects</div>}
          {projects?.map((p) => (
            <Fragment key={p.id}>
              <div class={!code && p.id === now.project && !now.id ? 'item on' : 'item'}>
                <button type="button" class="title" onClick={() => startNew(p.id)}>{p.name}</button>
              </div>
              {p.id === now.project && chats.filter((c) => c.project === p.id).map((c) => row(c, true))}
            </Fragment>
          ))}
          {projects && <button type="button" class="add" onClick={() => setNaming('')}>+ New project</button>}
          {projects && <div class="lab">Chats</div>}
          {loose.map((c) => row(c))}
        </nav>
        {status?.manage && <button type="button" class="b wide" onClick={() => api.manage().catch((e: Error) => { setDrawer(false); setError(e.message) })}>Manage halOS</button>}
        <div class="foot">
          <div class="fill"><b>{server.hostname}</b><div class="mut">{status ? 'Signed in as ' + status.user.name : server.address}</div></div>
          <button type="button" class="b" onClick={() => setAsking('out')}>Sign out</button>
        </div>
      </aside>
      {drawer && <div class="shade" onClick={() => setDrawer(false)} />}
      {code && folder ? (
        <CodeChat key={code.chat} server={server} status={status} folder={folder} id={code.chat} saved={() => void loadFolders()} menu={() => setDrawer(true)} another={() => showCode(folder, newId())} />
      ) : (
      <main>
        <header class="row">
          <button type="button" class="b menu" aria-label="Chats" onClick={() => setDrawer(true)}>☰</button>
          <div class="fill">
            <h1>{now.list.length ? titleOf(now.list) : project ? project.name : 'New chat'}</h1>
            <div class="mut state"><span class={running ? 'dot on' : 'dot'} />{server.hostname} · {!status ? 'not connected' : status.model ? status.model + (running ? '' : ' (not running)') : 'no model chosen'}</div>
          </div>
          <button type="button" class="b" aria-label={project ? 'New chat in ' + project.name : 'New chat'} onClick={() => startNew(project?.id)}>+</button>
        </header>
        {error && <p class="err bar" role="alert">{error}</p>}
        <div class="log">
          <div class="column">
            {!now.list.length && project && status && (
              <ProjectPage
                key={project.id} id={project.id} owner={status.user.name} context={status.context}
                chats={chats.filter((c) => c.project === project.id)} show={show}
                changed={() => api.projects().then(setProjects, () => {})}
                deleted={() => { startNew(); api.projects().then(setProjects, () => {}) }}
              />
            )}
            {!now.list.length && !project && <div class="hello"><Logo /><p class="mut">{running ? 'Ask ' + status!.model + ' something.' : 'A model has to run on halOS before you can chat.'}</p></div>}
            {now.list.map((m, i) => m.role === 'user'
              ? <div key={i} class="you">{m.images?.map((u) => <img src={u} alt="" />)}{m.text}</div>
              : (
                <div key={i} class="it">
                  {m.thinking && <details><summary class="mut">Thinking</summary><div class="mut pre">{m.thinking}</div></details>}
                  {m.tools?.map((t, n) => (
                    <details key={n}><summary class="mut">Used {t.name}{t.server && ' from ' + t.server}</summary><div class="mut pre">{t.args + '\n\n' + t.result}</div></details>
                  ))}
                  {m.text ? <Markdown text={m.text} writing={busy && i === now.list.length - 1} /> : busy && i === now.list.length - 1 && !now.waits && <p class="mut">Writing</p>}
                  {now.waits && i === now.list.length - 1 && <Allow chat={now} />}
                  {m.error && <p class="err">{m.error}</p>}
                  {m.stopped && <p class="mut">Stopped.</p>}
                  {m.cut && <p class="mut">The reply reached its longest length.</p>}
                  {!(busy && i === now.list.length - 1) && (
                    <div class="row">
                      {m.text && <Copy text={m.text} />}
                      {i === now.list.length - 1 && <button type="button" class="b" onClick={again} disabled={!status}>Try again</button>}
                    </div>
                  )}
                </div>
              ))}
            <div ref={end} />
          </div>
        </div>
        <form class="composer" onSubmit={(e) => { e.preventDefault(); send() }}>
          <textarea
            rows={1} value={draft} placeholder={project && !now.list.length ? 'Start a chat in this project' : 'Write a message'} aria-label="Message"
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              // On a phone Enter makes a new line; the button sends.
              if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send() }
              if (e.key === 'Escape') open.current.stop?.()
            }}
          />
          {busy
            ? <button type="button" class="b p" onClick={() => open.current.stop?.()}>Stop</button>
            : <button class="b p" disabled={!draft.trim() || !status}>Send</button>}
        </form>
      </main>
      )}
      {closing && (
        <Ask title={closing.chat ? 'Delete this chat?' : 'Close this folder?'} ok={closing.chat ? 'Delete' : 'Close'} cancel={() => setClosing(null)} run={() => void close()}>
          <p class="mut">{closing.chat ? closing.chat.title : 'Its code chats are deleted from this computer. The folder and its files stay as they are.'}</p>
        </Ask>
      )}
      {asking && (
        <Ask
          title={asking === 'out' ? 'Sign out of ' + server.hostname + '?' : 'Delete this chat?'}
          ok={asking === 'out' ? 'Sign out' : 'Delete'}
          cancel={() => setAsking(null)}
          run={() => (asking === 'out' ? void signOut() : void remove(asking))}
        >
          <p class="mut">{asking === 'out' ? 'To use it again, you pair the app with a new code. Your chats stay on halOS.' : asking.title}</p>
        </Ask>
      )}
      {naming !== null && (
        <Ask title="New project" ok="Create" off={!naming.trim()} cancel={() => setNaming(null)} run={() => void makeProject()}>
          <input aria-label="Name" placeholder="Name" maxLength={80} value={naming} onInput={(e) => setNaming(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void makeProject() }} />
        </Ask>
      )}
    </div>
  )
}

/** The model asks to run a tool. Nothing runs without a yes. */
function Allow({ chat }: { chat: Open }) {
  const { call, answer } = chat.waits!
  return (
    <section class="card" role="alertdialog" aria-label="Allow a tool?">
      <h3>{call.tool.skill ? 'Read the skill ' + call.tool.serverName + '?' : 'Run ' + call.tool.name + ' from ' + call.tool.serverName + '?'}</h3>
      {!call.tool.skill && <div class="mut pre">{call.args}</div>}
      <div class="row wrap end">
        <button type="button" class="b" onClick={() => answer(false)}>{call.tool.skill ? 'Don’t' : 'Don’t run it'}</button>
        <button type="button" class="b" onClick={() => { (chat.allowed ??= new Set()).add(call.tool.server + '/' + call.tool.name); answer(true) }}>Always in this chat</button>
        <button type="button" class="b p" onClick={() => answer(true)}>{call.tool.skill ? 'Read once' : 'Run once'}</button>
      </div>
    </section>
  )
}
