// The app on an Android emulator against a real halOS on this computer: it pairs with a code, is
// still paired after being started again (so Android's key store opened the token), opens the
// scanner, and signs out. Needs a booted emulator with the APK installed, `adb`, and halOS from its
// repository on port 8080 with `HALOS_LISTEN_APPS=127.0.0.1:8739 dev/run.sh`, not set up yet.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

const APP = 'io.github.n4berius.halos'
const HALOS = 'http://127.0.0.1:8080'
const out = 'test-output'
mkdirSync(out, { recursive: true })

const adb = (...args) => execFileSync('adb', args, { maxBuffer: 64 << 20 })
const shell = (...args) => adb('shell', ...args).toString()
const picture = (name) => writeFileSync(`${out}/${name}.png`, adb('exec-out', 'screencap', '-p'))

async function eventually(what, check, seconds = 40) {
  let last
  for (let i = 0; i < seconds * 4; i++) {
    try {
      const value = await check()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(250)
  }
  picture('gave-up')
  console.log(shell('uiautomator', 'dump', '/sdcard/screen.xml'), shell('cat', '/sdcard/screen.xml').match(/text="[^"]+"/g)?.join(' '))
  throw new Error(`Gave up waiting for ${what}${last ? `: ${last.message}` : ''}`)
}

/** What Android shows, as XML. */
function screen() {
  shell('uiautomator', 'dump', '/sdcard/screen.xml')
  return shell('cat', '/sdcard/screen.xml')
}

/** Taps Android's own button with these words, such as in a permission question. */
async function tap(words) {
  const at = await eventually(`a button “${words.source}”`, () => {
    let shown = screen()
    // A slow emulator's home screen now and then stops responding, and its question lies over ours.
    const stuck = /<node [^>]*text="Wait"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(shown)
    if (stuck && shown.includes('responding')) {
      const [a, b, c, d] = stuck.slice(1).map(Number)
      shell('input', 'tap', String((a + c) / 2), String((b + d) / 2))
      shown = screen()
    }
    for (const node of shown.match(/<node [^>]*>/g) ?? []) {
      const text = /text="([^"]*)"/.exec(node)?.[1]
      const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)
      if (text && words.test(text) && bounds) {
        const [, a, b, c, d] = bounds.map(Number)
        return [(a + c) / 2, (b + d) / 2]
      }
    }
  })
  shell('input', 'tap', String(at[0]), String(at[1]))
}

/** Starts the app and gives a way to run script in its page. */
async function start() {
  // A new emulator's own parts now and then stop and start again.
  await eventually('Android to start the app', () => shell('am', 'start', '-W', '-n', `${APP}/.MainActivity`), 90)
  const pid = await eventually('the app to run', () => shell('pidof', APP).trim())
  adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`)
  const page = await eventually('the page', async () => (await (await fetch('http://127.0.0.1:9222/json')).json()).find((p) => p.type === 'page'))
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed })
  const waiting = new Map()
  let number = 0
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(data)
    waiting.get(answer.id)?.(answer)
  }
  const run = async (script) => {
    const id = ++number
    const answer = new Promise((done) => waiting.set(id, done))
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: `(() => { ${script} })()`, returnByValue: true } }))
    const { result, error } = await answer
    assert.ok(!error && !result.exceptionDetails, JSON.stringify(error ?? result.exceptionDetails))
    return result.result.value
  }
  await eventually('the page to show', () => run("return !!document.querySelector('h1')"))
  return run
}

// textContent: on a phone the list of chats, with who is signed in, waits off the screen.
const says = (run, text) => eventually(text, () => run(`return document.body.textContent.includes(${JSON.stringify(text)})`))
const click = (run, label) => run(`[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`)
const type = (run, selector, text) => run(`const e = document.querySelector('${selector}'); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true }))`)
/** Android may ask before an app reaches the local network: from version 17 on. */
const allowNetwork = async () => {
  if (Number(shell('getprop', 'ro.build.version.sdk')) >= 37) await tap(/^Allow$/i)
}

// halOS: its first password, and a code for an app.
let cookie = ''
const api = async (path, body) => {
  const answer = await fetch(`${HALOS}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-halos': '1', cookie }, body: JSON.stringify(body) })
  assert.ok(answer.ok, `${path}: ${answer.status} ${await answer.clone().text()}`)
  cookie = answer.headers.get('set-cookie')?.split(';')[0] ?? cookie
  return answer.json()
}
await api('/setup', { password: 'a password for the test' })
const { code } = await api('/apps/code', { manage: true })

// A slow emulator now and then says that its own home screen isn't responding, over the app.
shell('settings', 'put', 'global', 'hide_error_dialogs', '1')

let run = await start()
// The first frames take a while on an emulator.
await sleep(3000)
await picture('1-connect')
assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, 'scrolls sideways')

// The scanner asks for the camera, opens, and going back changes nothing.
await click(run, 'Scan the code')
await tap(/^(While using the app|Allow)$/i)
await sleep(3000)
picture('2-scan')
shell('input', 'keyevent', 'KEYCODE_BACK')
await eventually('the form again', () => run("return !document.querySelector('.connect button:disabled')"))
assert.equal(await run("return document.querySelector('.err')?.textContent ?? ''"), '')

// 10.0.2.2 is this computer, as the emulator sees it.
await type(run, 'input[name=address]', '10.0.2.2')
await type(run, 'input[name=code]', code)
await click(run, 'Connect')
await allowNetwork()
await says(run, 'Signed in as')
picture('3-chat')

// halOS's own page, in a screen of its own. halOS before 0.2.9 has no switch for that.
const apps = await (await fetch(`${HALOS}/api/apps`, { headers: { cookie } })).json()
if (apps.some((app) => app.manage)) {
  // An admin's app that manages halOS asks to show its alerts.
  await tap(/^Allow$/i)
  await eventually('Manage halOS', () => run("return [...document.querySelectorAll('button')].some((b) => b.textContent === 'Manage halOS')"))
  await click(run, 'Manage halOS')
  await eventually('halOS’s page', () => /text="(Overview|Choose a model)"/.test(screen()))
  picture('3b-manage')
  shell('input', 'keyevent', 'KEYCODE_BACK')
  await eventually('the chat again', () => !screen().includes('‹ Chat'))
} else console.log('This halOS has no "Manage halOS": not tried.')

// A project, and a file from the phone for it, picked in Android's own screen.
if ((await fetch(`${HALOS}/api/projects`, { headers: { cookie } })).ok) {
  writeFileSync(`${out}/phone-notes.txt`, 'The server is in the hall.\n')
  adb('push', `${out}/phone-notes.txt`, '/sdcard/Download/phone-notes.txt')
  shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Download/phone-notes.txt')
  await click(run, '+ New project')
  await type(run, 'dialog input', 'Home server')
  await click(run, 'Create')
  await eventually('the project', () => run("return !!document.querySelector('.pick')"))
  await sleep(1000)
  assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, 'scrolls sideways')
  picture('7-project')
  await tap(/^Add$/)
  await sleep(3000)
  picture('8-picker')
  await tap(/^phone-notes\.txt$/)
  await says(run, 'phone-notes.txt')
  await eventually('the file on halOS', async () => {
    const [{ id }] = await (await fetch(`${HALOS}/api/projects`, { headers: { cookie } })).json()
    const project = await (await fetch(`${HALOS}/api/projects/${id}`, { headers: { cookie } })).json()
    return project.files[0]?.text === 'The server is in the hall.\n'
  })
  picture('9-file')

  // A tool server of the phone's own: one here in plain http, and one on the web in https.
  const tools = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part })
    request.on('end', () => {
      if (request.method !== 'POST') return response.writeHead(405).end()
      const { id, method, params } = JSON.parse(body)
      if (id === undefined) return response.writeHead(202).end()
      const result = method === 'initialize'
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } }
        : { tools: [{ name: 'ring', description: 'Rings a bell.', inputSchema: { type: 'object' } }] }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })
  })
  await new Promise((done) => tools.listen(8765, '127.0.0.1', done))
  const addServer = async (name, url) => {
    await run("[...document.querySelectorAll('section.card')].find((s) => s.querySelector('h3')?.textContent === 'Tools').querySelector('button').click()")
    await type(run, 'dialog input[aria-label=Name]', name)
    await type(run, 'dialog input[aria-label="Address or program"]', url)
    await run("[...document.querySelectorAll('dialog button')].find((b) => b.textContent === 'Add').click()")
  }
  await addServer('Bell', 'http://10.0.2.2:8765/mcp')
  await eventually('the tool server', () => run("return !document.querySelector('dialog') && !!document.querySelector('.check input:checked')"))
  picture('10-tools')
  // No tool server is there, but the certificate has to be checked to find that out.
  await addServer('Web', 'https://example.com/mcp')
  const said = await eventually('the answer from the web', () => run("return document.querySelector('dialog .err')?.textContent"), 60)
  console.log('https said:', said)
  assert.ok(!/certificate|issuer/i.test(said), said)
  await click(run, 'Cancel')
  tools.close()
  // A skill from a .md file, which Android has to let through its picker.
  writeFileSync(`${out}/phone-skill.md`, '---\nname: bells\ndescription: How to ring the bell.\n---\nRing it twice.\n')
  adb('push', `${out}/phone-skill.md`, '/sdcard/Download/phone-skill.md')
  shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file:///sdcard/Download/phone-skill.md')
  await tap(/^Add skill$/)
  await sleep(3000)
  picture('11-skill-picker')
  await tap(/^phone-skill\.md$/)
  await says(run, 'How to ring the bell.')
  assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, 'scrolls sideways')
  picture('12-skill')
} else console.log('This halOS has no projects: not tried.')

// halOS's alerts become notifications. What was there at the first look counts as seen, so forget
// that, start the app again, and they are new.
const list = await (await fetch(`${HALOS}/api/apps`, { headers: { cookie } })).json()
if (list.some((app) => app.manage)) {
  const seen = 'shared_prefs/halos-alerts.xml'
  await eventually('the first look at the alerts', () => shell('run-as', APP, 'cat', seen).includes('name="seen"'))
  shell('run-as', APP, 'sed', '-i', '/name=.seen./d', seen) // no quotes: adb's shell would eat them
  shell('am', 'force-stop', APP)
  run = await start()
  // Only those that show now: dumpsys also remembers ones that are gone.
  const shown = () => shell('cmd', 'notification', 'list').split('\n').filter((key) => key.includes(`|${APP}|`))
  await eventually('a notification', () => shown().length, 90)
  console.log('Notifications showing:', shown().length, '|', adb('logcat', '-d', '-s', 'halOS').toString().trim())
  shell('cmd', 'statusbar', 'expand-notifications')
  await sleep(2000)
  picture('6-notification')
  shell('cmd', 'statusbar', 'collapse')
}

// The keyboard doesn't cover the message box.
const box = () => run("return Math.round(document.querySelector('textarea').getBoundingClientRect().bottom) + ' of ' + innerHeight")
await run("document.querySelector('textarea').focus()")
const middle = await run("const r = document.querySelector('textarea').getBoundingClientRect(); return [(r.left + r.width / 2) * devicePixelRatio, (r.top + r.height / 2) * devicePixelRatio]")
shell('input', 'tap', String(Math.round(middle[0])), String(Math.round(middle[1] + 60)))
await sleep(5000)
picture('4-keyboard')
console.log('The message box ends at', await box())
shell('input', 'keyevent', 'KEYCODE_BACK')

// Started again, it is still paired.
shell('am', 'force-stop', APP)
run = await start()
await says(run, 'Signed in as')
const kept = shell('run-as', APP, 'find', '.', '-name', 'server.json', '-exec', 'cat', '{}', '+')
assert.ok(kept.length > 40, 'the saved sign-in was not found')
assert.ok(!kept.includes('token') && !kept.includes('10.0.2.2'), 'the saved sign-in is readable')
picture('5-again')

await click(run, 'Sign out')
await run("document.querySelector('dialog .p').click()")
await says(run, 'Connect to your halOS')
console.log('The app pairs, keeps its sign-in in the key store, opens the scanner and signs out.')
process.exit(0)
