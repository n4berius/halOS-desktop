// The chat, with the earlier ones beside it, or behind a button on a narrow screen. halOS keeps
// them, so they are the same as on its web page.
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'preact/hooks'
import { api, type Message, type SavedChat, type Status, type Where } from '../api'
import { Markdown } from '../markdown'
import { answer } from '../talk'
import { Copy, Logo } from '../ui'

interface Open { id: string; list: Message[]; stop?: () => void }
const fresh = (): Open => ({ id: '', list: [] })
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')
const titleOf = (list: Message[]) => (list[0]?.text.replace(/\s+/g, ' ') || 'A picture').slice(0, 80)

export function Chat({ server, signOut }: { server: Where; signOut: () => Promise<void> }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [chats, setChats] = useState<SavedChat[]>([])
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
  }
  useEffect(() => {
    load()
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
      await api.save(chat.id, titleOf(chat.list), chat.list, status.user.name)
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
    // The question is kept before the reply, so that the chat is there if the app closes.
    const question = taken ? undefined : keep({ id: chat.id, list: asked })
    chat.list.push(me)
    const running = answer(taken ? null : asked, { id: taken ?? newId(), chat: chat.id }, me, redraw as () => void)
    chat.stop = running.stop
    redraw(0)
    await running.done
    await question
    chat.stop = undefined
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
    if (c.id === open.current.id) return
    try {
      const { messages } = await api.chat(c.id)
      open.current = { id: c.id, list: messages }
      redraw(0)
    } catch (e) { setError((e as Error).message) }
  }
  const startNew = () => { open.current = fresh(); setDrawer(false); redraw(0) }
  const remove = async (c: SavedChat) => {
    setAsking(null)
    try {
      await api.remove(c.id)
      if (c.id === open.current.id) { open.current.stop?.(); startNew() }
      setChats(await api.chats())
    } catch (e) { setError((e as Error).message) }
  }

  const busy = !!now.stop
  const running = !!status?.running
  return (
    <div class="chat">
      <aside class={drawer ? 'side open' : 'side'}>
        <div class="row brand"><Logo size={24} /><b>halOS</b></div>
        <button type="button" class="b wide" onClick={startNew}>New chat</button>
        <nav aria-label="Recent chats">
          {chats.map((c) => (
            <div key={c.id} class={c.id === now.id ? 'item on' : 'item'}>
              <button type="button" class="title" onClick={() => show(c)}>{c.title}</button>
              <button type="button" class="x" aria-label={'Delete ' + c.title} onClick={() => setAsking(c)}>×</button>
            </div>
          ))}
        </nav>
        {status?.manage && <button type="button" class="b wide" onClick={() => api.manage().catch((e: Error) => { setDrawer(false); setError(e.message) })}>Manage halOS</button>}
        <div class="foot">
          <div class="fill"><b>{server.hostname}</b><div class="mut">{status ? 'Signed in as ' + status.user.name : server.address}</div></div>
          <button type="button" class="b" onClick={() => setAsking('out')}>Sign out</button>
        </div>
      </aside>
      {drawer && <div class="shade" onClick={() => setDrawer(false)} />}
      <main>
        <header class="row">
          <button type="button" class="b menu" aria-label="Chats" onClick={() => setDrawer(true)}>☰</button>
          <div class="fill">
            <h1>{now.list.length ? titleOf(now.list) : 'New chat'}</h1>
            <div class="mut state"><span class={running ? 'dot on' : 'dot'} />{server.hostname} · {!status ? 'not connected' : status.model ? status.model + (running ? '' : ' (not running)') : 'no model chosen'}</div>
          </div>
          <button type="button" class="b" aria-label="New chat" onClick={startNew}>+</button>
        </header>
        {error && <p class="err bar" role="alert">{error}</p>}
        <div class="log">
          <div class="column">
            {!now.list.length && <div class="hello"><Logo /><p class="mut">{running ? 'Ask ' + status!.model + ' something.' : 'A model has to run on halOS before you can chat.'}</p></div>}
            {now.list.map((m, i) => m.role === 'user'
              ? <div key={i} class="you">{m.images?.map((u) => <img src={u} alt="" />)}{m.text}</div>
              : (
                <div key={i} class="it">
                  {m.thinking && <details><summary class="mut">Thinking</summary><div class="mut pre">{m.thinking}</div></details>}
                  {m.text ? <Markdown text={m.text} /> : busy && i === now.list.length - 1 && <p class="mut">Writing</p>}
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
            rows={1} value={draft} placeholder="Write a message" aria-label="Message"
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
      {asking && (
        <Confirm
          title={asking === 'out' ? 'Sign out of ' + server.hostname + '?' : 'Delete this chat?'}
          text={asking === 'out' ? 'To use it again, you pair the app with a new code. Your chats stay on halOS.' : asking.title}
          ok={asking === 'out' ? 'Sign out' : 'Delete'}
          cancel={() => setAsking(null)}
          run={() => (asking === 'out' ? void signOut() : void remove(asking))}
        />
      )}
    </div>
  )
}

function Confirm(p: { title: string; text: string; ok: string; cancel: () => void; run: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} onClose={p.cancel}>
      <h2>{p.title}</h2>
      <p class="mut">{p.text}</p>
      <div class="row end"><button type="button" class="b" onClick={p.cancel}>Cancel</button><button type="button" class="b p" onClick={p.run}>{p.ok}</button></div>
    </dialog>
  )
}
