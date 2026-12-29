// Small parts that the screens share.
import { useState } from 'preact/hooks'

/** The halOS mark: an "h" with a tilted halo. */
export const Logo = ({ size = 48 }: { size?: number }) => (
  <svg class="logo" width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <path d="M17 9v46M17 42a12.5 12.5 0 0 1 25 0v13" stroke="currentColor" stroke-width="9" stroke-linecap="round" />
    <ellipse cx="42" cy="13" rx="15" ry="5.5" transform="rotate(-8 42 13)" stroke="var(--halo)" stroke-width="5.5" />
  </svg>
)

export function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  const copy = () => navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }, () => {})
  return <button type="button" class="b" onClick={copy}>{done ? 'Copied' : 'Copy'}</button>
}
