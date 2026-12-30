// A project: what its chats are told, its files, and the chats themselves.
import { useEffect, useState } from 'preact/hooks'
import { api, type Project, type SavedChat } from '../api'
import { Ask } from '../ui'

/** halOS takes up to this much for one project, and up to 50 files. */
const MOST = 4 * 1000 * 1000
const size = (text: string) => new TextEncoder().encode(text).length
const shown = (bytes: number) => (bytes < 1000 ? bytes + ' B' : bytes < 1e6 ? Math.round(bytes / 1000) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB')

type Asking = { rename: string } | { instructions: string } | 'delete' | null

export function ProjectPage(p: { id: string; owner: string; chats: SavedChat[]; show: (c: SavedChat) => void; changed: () => void; deleted: () => void }) {
  const [project, setProject] = useState<Project | null>(null)
  const [asking, setAsking] = useState<Asking>(null)
  const [error, setError] = useState('')
  const say = (e: Error) => setError(e.message)
  useEffect(() => { api.project(p.id).then(setProject, say) }, [])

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
      {asking && asking !== 'delete' && ('rename' in asking ? (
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
