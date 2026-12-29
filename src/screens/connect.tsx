// Pairing: the server's address and the code from its web page.
import { useState } from 'preact/hooks'
import { api } from '../api'
import { readPairing } from '../pair'
import { Logo } from '../ui'

// A phone has a camera, and halOS shows the code as a picture too.
const phone = /Android/.test(navigator.userAgent)

export function Connect({ done, note }: { done: () => void; note?: string }) {
  const [address, setAddress] = useState('halos.local')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pair = async (address: string, code: string) => {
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
  const connect = (e: Event) => {
    e.preventDefault()
    void pair(address, code)
  }
  const scan = async () => {
    setError('')
    try {
      const { text } = await api.scan()
      if (!text) return
      const found = readPairing(text)
      if (!found) return setError('That isn’t a pairing code from halOS.')
      setAddress(found.address)
      setCode(found.code)
      await pair(found.address, found.code)
    } catch (problem) {
      // Android's side answers with words, or with an object that holds them.
      setError(typeof problem === 'string' ? problem : ((problem as Error).message ?? 'The camera can’t be used. Type the code.'))
    }
  }
  return (
    <main class="connect">
      <form onSubmit={connect}>
        <Logo />
        <h1>Connect to your halOS</h1>
        <p class="mut">On the halOS web page, open <b>Connect an app</b>, then <b>halOS app</b>, and press <b>Pair an app</b>.</p>
        {note && <p class="note">{note}</p>}
        {phone && (
          <>
            <button type="button" class="b p" onClick={scan} disabled={busy}>Scan the code</button>
            <div class="or mut">or type it</div>
          </>
        )}
        <label>Server address<input name="address" value={address} onInput={(e) => setAddress(e.currentTarget.value)} autocapitalize="off" spellcheck={false} required /></label>
        <label>Code<input name="code" class="code" value={code} onInput={(e) => setCode(e.currentTarget.value)} inputMode="numeric" autocomplete="one-time-code" placeholder="1234 5678" required /></label>
        {error && <p class="err" role="alert">{error}</p>}
        <button class={phone ? 'b' : 'b p'} disabled={busy}>{busy ? 'Connecting' : 'Connect'}</button>
      </form>
    </main>
  )
}
