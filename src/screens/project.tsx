// A project: what its chats are told, its files, and the chats themselves.
import { useEffect, useState } from 'preact/hooks'
import { api, type Project, type SavedChat, type ToolServers } from '../api'
import { newId } from '../id'
import { preamble } from '../talk'
import { Ask } from '../ui'

/** A phone can't run programs. */
const computer = !/Android|iPhone|iPad/.test(navigator.userAgent)

/** halOS takes up to this much for one project, and up to 50 files. */
const MOST = 4 * 1000 * 1000
const size = (text: string) => new TextEncoder().encode(text).length
const shown = (bytes: number) => (bytes < 1000 ? bytes + ' B' : bytes < 1e6 ? Math.round(bytes / 1000) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB')

type Asking = { rename: string } | { instructions: string } | { name: string; at: string } | 'delete' | null

export function ProjectPage(p: { id: string; owner: string; context?: number | null; chats: SavedChat[]; show: (c: SavedChat) => void; changed: () => void; deleted: () => void }) {
  const [project, setProject] = useState<Project | null>(null)
  const [asking, setAsking] = useState<Asking>(null)
  const [error, setError] = useState('')
  const say = (e: Error) => setError(e.message)
  const [tools, setTools] = useState<ToolServers>({ servers: [], skills: [], on: {} })
  const [adding, setAdding] = useState(false)
  const loadTools = () => api.toolServers().then(setTools, say)
  useEffect(() => { api.project(p.id).then(setProject, say); void loadTools() }, [])
  const tool = async (what: Promise<void>) => {
    setError('')
    try { await what } catch (e) { say(e as Error) }
    await loadTools()
  }
  const addSkill = async (input: HTMLInputElement) => {
    const f = input.files?.[0]
    input.value = ''
    if (!f) return
    const id = newId()
    await tool(f.text().then((text) => api.addSkill(id, f.name, text)).then(() => api.switchToolServer(p.id, id, true)))
  }
  const addServer = async (name: string, at: string) => {
    const id = newId()
    setAdding(true)
    setError('')
    try {
      await api.addToolServer(id, name, at)
      await api.switchToolServer(p.id, id, true)
      setAsking(null)
    } catch (e) { say(e as Error) }
    setAdding(false)
    await loadTools()
  }

  /** Changes what halOS has now, not what was here when the page opened. */
  const change = async (how: (now: Project) => Project) => {
    setAsking(null)
    setError('')
    try {
      const next = how(await api.project(p.id))
      await api.saveProject(p.id, next, p.owner)
      setProject(next)
      p.changed()
    } catch (e) { say(e as Error) }
  }
  const add = async (input: HTMLInputElement) => {
    const chosen = [...(input.files ?? [])]
    input.value = ''
    const read: Project['files'] = []
    for (const f of chosen) {
      if (f.size > MOST) return setError(f.name + ' is too large. A project holds up to 4 MB of text.')
      const text = await f.text()
      // Not text: a picture, a PDF, a program.
      if (text.includes('\u0000') || text.includes('\ufffd')) return setError(f.name + ' isn’t a text file.')
      read.push({ name: f.name, text })
    }
    await change((now) => {
      // A file of the same name takes the place of the old one.
      const files = [...now.files.filter((f) => !read.some((r) => r.name === f.name)), ...read]
      if (files.reduce((sum, f) => sum + size(f.text), 0) > MOST) throw new Error('A project holds up to 4 MB of text.')
      return { ...now, files }
    })
  }
  const remove = async () => {
    setAsking(null)
    try {
      await api.removeProject(p.id)
      p.deleted()
    } catch (e) { say(e as Error) }
  }

  // About four characters to a token: enough to see whether the files are too much.
  const full = project && p.context ? Math.ceil((preamble(project).length / 4 / p.context) * 100) : 0
  if (!project) return error ? <p class="err" role="alert">{error}</p> : <p class="mut">Loading</p>
  return (
    <>
      {error && <p class="err" role="alert">{error}</p>}
      <section class="card">
        <div class="row"><h3 class="fill">Instructions</h3><button type="button" class="b" onClick={() => setAsking({ instructions: project.instructions })}>Edit</button></div>
        <p class="mut pre">{project.instructions || 'What the model should know or do in every chat of this project.'}</p>
      </section>
      <section class="card">
        <div class="row">
          <h3 class="fill">Files</h3>
          <label class="b pick">Add<input type="file" multiple onChange={(e) => void add(e.currentTarget)} /></label>
        </div>
        <p class="mut">Text files, sent to the model with every chat in this project.</p>
        {project.files.map((f) => (
          <div key={f.name} class="line">
            <span class="fill">{f.name}</span>
            <span class="mut">{shown(size(f.text))}</span>
            <button type="button" class="x" aria-label={'Remove ' + f.name} onClick={() => void change((now) => ({ ...now, files: now.files.filter((o) => o.name !== f.name) }))}>×</button>
          </div>
        ))}
        {full > 0 && project.files.length + project.instructions.length > 0 && (
          <>
            <progress max={100} value={Math.min(full, 100)} aria-label="How full the model gets" />
            <p class={full > 75 ? 'err' : 'mut'}>Instructions and files fill about {full}% of what the model can hold at once.</p>
          </>
        )}
      </section>
      <section class="card">
        <div class="row wrap">
          <h3 class="fill">Tools</h3>
          <button type="button" class="b" onClick={() => { setError(''); setAsking({ name: '', at: '' }) }}>Add server</button>
          <label class="b pick">Add skill<input type="file" accept=".md,.txt,text/*" onChange={(e) => void addSkill(e.currentTarget)} /></label>
        </div>
        <p class="mut">Tool servers (MCP) and skills that you add, kept on this device. The model asks before it uses one.</p>
        {[...tools.servers.map((s) => ({ ...s, about: s.url || s.command })), ...tools.skills.map((s) => ({ ...s, about: 'Skill: ' + s.description }))].map((s) => (
          <div key={s.id} class="line">
            <label class="fill check">
              <input type="checkbox" checked={tools.on[p.id]?.includes(s.id) ?? false} onChange={(e) => void tool(api.switchToolServer(p.id, s.id, e.currentTarget.checked))} />
              <span>{s.name}<br /><span class="mut">{s.about}</span></span>
            </label>
            <button type="button" class="x" aria-label={'Remove ' + s.name} onClick={() => void tool(api.removeToolServer(s.id))}>×</button>
          </div>
        ))}
      </section>
      {p.chats.length > 0 && (
        <section class="card">
          <h3>Chats</h3>
          {p.chats.map((c) => (
            <div key={c.id} class="line">
              <button type="button" class="open" onClick={() => p.show(c)}>{c.title}</button>
              <span class="mut">{new Date(c.updated * 1000).toLocaleDateString()}</span>
            </div>
          ))}
        </section>
      )}
      <div class="row">
        <button type="button" class="b" onClick={() => setAsking({ rename: project.name })}>Rename</button>
        <button type="button" class="b" onClick={() => setAsking('delete')}>Delete project</button>
      </div>
      {asking === 'delete' && (
        <Ask title={'Delete ' + project.name + '?'} ok="Delete" cancel={() => setAsking(null)} run={() => void remove()}>
          <p class="mut">Its instructions and files are deleted. Its chats stay, under Chats.</p>
        </Ask>
      )}
      {asking && asking !== 'delete' && 'at' in asking && (
        <Ask title="Add a tool server" ok={adding ? 'Trying it' : 'Add'} off={adding || !asking.name.trim() || !asking.at.trim()} cancel={() => setAsking(null)} run={() => void addServer(asking.name, asking.at)}>
          <input aria-label="Name" placeholder="Name" maxLength={40} value={asking.name} onInput={(e) => setAsking({ ...asking, name: e.currentTarget.value })} />
          <input aria-label="Address or program" placeholder={computer ? 'https://… or a program to run' : 'https://example.com/mcp'} value={asking.at} onInput={(e) => setAsking({ ...asking, at: e.currentTarget.value })} />
          <p class="mut">A server sees what the model sends it. Add only one you trust.</p>
          {error && <p class="err" role="alert">{error}</p>}
        </Ask>
      )}
      {asking && asking !== 'delete' && !('at' in asking) && ('rename' in asking ? (
        <Ask title="Rename the project" ok="Save" off={!asking.rename.trim()} cancel={() => setAsking(null)} run={() => void change((now) => ({ ...now, name: asking.rename.trim() }))}>
          <input aria-label="Name" maxLength={80} value={asking.rename} onInput={(e) => setAsking({ rename: e.currentTarget.value })} />
        </Ask>
      ) : (
        <Ask title="Instructions" ok="Save" cancel={() => setAsking(null)} run={() => void change((now) => ({ ...now, instructions: asking.instructions }))}>
          <textarea aria-label="Instructions" maxLength={32000} value={asking.instructions} onInput={(e) => setAsking({ instructions: e.currentTarget.value })} />
        </Ask>
      ))}
    </>
  )
}
