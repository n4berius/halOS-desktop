// Pairing: the server's address and the code from its web page.
import { useState } from 'preact/hooks'
import { api } from '../api'
import { Logo } from '../ui'

export function Connect({ done, note }: { done: () => void; note?: string }) {
  const [address, setAddress] = useState('halos.local')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const connect = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.pair(address, code)
      done()
    } catch (problem) {
      setError((problem as Error).message)
      setBusy(false)
    }
  }
  return (
    <main class="connect">
      <form onSubmit={connect}>
        <Logo />
        <h1>Connect to your halOS</h1>
        <p class="mut">On the halOS web page, open <b>Connect an app</b>, then <b>halOS app</b>, and press <b>Pair an app</b>.</p>
        {note && <p class="note">{note}</p>}
        <label>Server address<input name="address" value={address} onInput={(e) => setAddress(e.currentTarget.value)} autocapitalize="off" spellcheck={false} required /></label>
        <label>Code<input name="code" class="code" value={code} onInput={(e) => setCode(e.currentTarget.value)} inputMode="numeric" autocomplete="one-time-code" placeholder="1234 5678" required /></label>
        {error && <p class="err" role="alert">{error}</p>}
        <button class="b p" disabled={busy}>{busy ? 'Connecting' : 'Connect'}</button>
      </form>
    </main>
  )
}
