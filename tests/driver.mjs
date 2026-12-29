// Drives the built app through tauri-driver, for the tests here.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const app = resolve(process.env.APP ?? 'target/release/halos-desktop')
export const out = 'test-output'
const server = 'http://127.0.0.1:4444'

async function call(method, path, body) {
  const response = await fetch(server + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const { value } = await response.json()
  if (!response.ok) throw new Error(`${method} ${path}: ${value?.message ?? response.status}`)
  return value
}

/** Tries until it works, for at most ten seconds. */
export async function eventually(what, check) {
  let last
  for (let i = 0; i < 100; i++) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(100)
  }
  throw new Error(`Gave up waiting for ${what}${last ? `: ${last.message}` : ''}`)
}

/** Starts the app under tauri-driver, hands it to `look`, and closes it again. */
export async function open(env, look) {
  // Cut off from the desktop you work on: otherwise its dark mode or its screen would be used.
  const own = { DBUS_SESSION_BUS_ADDRESS: 'disabled:', GDK_BACKEND: 'x11' }
  const driver = spawn('tauri-driver', ['--port', '4444'], { stdio: 'inherit', env: { ...process.env, ...own, ...env } })
  const failed = new Promise((_, reject) => driver.once('error', reject))
  let session
  try {
    await Promise.race([eventually('tauri-driver', () => call('GET', '/status')), failed])
    const { sessionId } = await call('POST', '/session', {
      capabilities: { alwaysMatch: { browserName: 'wry', 'tauri:options': { application: app } } },
    })
    session = `/session/${sessionId}`
    const run = (script) => call('POST', `${session}/execute/sync`, { script, args: [] })
    await eventually('the page', () => run("return !!document.querySelector('h1')"))
    await look({
      run,
      resize: (width, height) => call('POST', `${session}/window/rect`, { width, height }),
      picture: async (name) => writeFileSync(`${out}/${name}.png`, await call('GET', `${session}/screenshot`), 'base64'),
    })
  } finally {
    if (session) await call('DELETE', session).catch(() => {})
    driver.kill()
    await new Promise((done) => (driver.exitCode === null && driver.signalCode === null ? driver.once('exit', done) : done()))
  }
}
