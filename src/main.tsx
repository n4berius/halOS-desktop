import '@fontsource/hanken-grotesk/latin-400.css'
import '@fontsource/hanken-grotesk/latin-700.css'
import './styles.css'
import { render } from 'preact'
import { App } from './app'

// Light or dark, as the system says.
const dark = matchMedia('(prefers-color-scheme: dark)')
const follow = () => document.documentElement.classList.toggle('dark', dark.matches)
follow()
dark.addEventListener('change', follow)

render(<App />, document.getElementById('app')!)
