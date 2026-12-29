import { useEffect, useState } from 'preact/hooks'
import { api, on, type Where } from './api'
import { Chat } from './screens/chat'
import { Connect } from './screens/connect'

export function App() {
  // undefined: not read yet. null: not paired.
  const [server, setServer] = useState<Where | null | undefined>(undefined)
  const [note, setNote] = useState('')
  const read = () => api.paired().then(setServer, (e: Error) => { setNote(e.message); setServer(null) })
  useEffect(() => {
    on.unpaired = () => {
      setNote('This app isn’t paired with halOS any more. Pair it again.')
      void api.unpair().finally(() => setServer(null))
    }
    void read()
  }, [])
  if (server === undefined) return null
  if (!server) return <Connect note={note} done={() => { setNote(''); void read() }} />
  return <Chat key={server.address} server={server} signOut={async () => { await api.unpair().catch((e: Error) => setNote(e.message)); setNote(''); setServer(null) }} />
}
