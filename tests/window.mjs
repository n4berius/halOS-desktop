// Opens the built app and looks at its window: does the page show, in the halOS look, at its normal
// size and at the width of a phone? Linux only, after `npm run tauri build`. It needs a display
// (xvfb-run gives one), `tauri-driver` and WebKitWebDriver. See CONTRIBUTING.md.
//
//   xvfb-run -a node tests/window.mjs
//
// The pictures it looks at are kept in test-output/.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const app = resolve(process.env.APP ?? 'target/release/halos-desktop')
const out = 'test-output'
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
async function eventually(what, check) {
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
async function open(env, look) {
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
    await eventually('the page', () => run("return document.querySelector('h1')?.textContent === 'halOS Desktop'"))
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

mkdirSync(out, { recursive: true })

await open({ GTK_THEME: 'Adwaita' }, async ({ run, resize, picture }) => {
  // The style sheet and the font arrived, so the content security policy lets the app's own files in.
  assert.equal(await run("return getComputedStyle(document.querySelector('h1')).fontSize"), '24px')
  await eventually('the font', () => run(`return [...document.fonts]
    .some((f) => f.family.includes('Hanken Grotesk') && f.weight === '700' && f.status === 'loaded')`))
  assert.equal(await run('return Object.isFrozen(Object.prototype)'), true, 'freezePrototype is off')
  assert.equal(await run("return document.documentElement.classList.contains('dark')"), false)

  for (const [width, height] of [[1000, 700], [360, 640]]) {
    await resize(width, height)
    await eventually(`a width of ${width}`, () => run(`return innerWidth === ${width}`))
    const sticking = await run(`return [...document.querySelectorAll('h1, p, svg')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight })
      .map((e) => e.tagName)`)
    assert.deepEqual(sticking, [], `sticks out at ${width}`)
    assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, `scrolls sideways at ${width}`)
    await picture(`light-${width}`)
  }

  // The window can't be sent to a web page, and can't open one in a new window.
  let asked = 0
  const web = createServer((_, response) => { asked += 1; response.end('<h1>a page from the network</h1>') })
  await new Promise((done) => web.listen(0, '127.0.0.1', done))
  const address = `http://127.0.0.1:${web.address().port}/`
  try {
    await run(`window.open('${address}'); setTimeout(() => { location.href = '${address}' })`)
    await sleep(2000)
    assert.equal(asked, 0, 'the window asked a web server for a page')
    assert.equal(await run("return document.querySelector('h1').textContent"), 'halOS Desktop')
  } finally {
    web.close()
    web.closeAllConnections()
  }
})

// A dark system gets the dark look.
await open({ GTK_THEME: 'Adwaita:dark' }, async ({ run, picture }) => {
  await eventually('the dark look', () => run("return document.documentElement.classList.contains('dark')"))
  await picture('dark')
})

console.log('The window looks as it should.')
