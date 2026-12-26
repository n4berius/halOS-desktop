/** The halOS mark: an "h" with a tilted halo. */
const Logo = () => (
  <svg width="48" height="48" viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <path d="M17 9v46M17 42a12.5 12.5 0 0 1 25 0v13" stroke="currentColor" stroke-width="9" stroke-linecap="round" />
    <ellipse cx="42" cy="13" rx="15" ry="5.5" transform="rotate(-8 42 13)" stroke="var(--halo)" stroke-width="5.5" />
  </svg>
)

export const App = () => (
  <main class="empty">
    <Logo />
    <h1>halOS Desktop</h1>
    <p class="mut">There is nothing to do here yet. This early version only opens a window.</p>
  </main>
)
