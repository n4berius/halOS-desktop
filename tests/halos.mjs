// The app against a real halOS: pairs it with a code, chats, makes a project, and signs out. Not part of Checks,
// which has no halOS. Start one (in the halOS repository, `HALOS_LISTEN_APPS=127.0.0.1:8739
// dev/run.sh`, with a model running), get a code under Connect an app, and then:
//
//   HALOS_CODE=12345678 xvfb-run -a node tests/halos.mjs
//
// HALOS_ADDRESS says where it is, halos.local if not set. The app must not be paired yet.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eventually, open, out } from './driver.mjs'

const code = process.env.HALOS_CODE
const address = process.env.HALOS_ADDRESS ?? 'halos.local'
assert.ok(code, 'Set HALOS_CODE')
mkdirSync(out, { recursive: true })
// A home of its own, so that nothing of yours is read or changed.
const home = mkdtempSync(join(tmpdir(), 'halos-app-'))
const env = { GTK_THEME: 'Adwaita:dark', HOME: home, XDG_DATA_HOME: join(home, 'data'), XDG_CONFIG_HOME: join(home, 'config') }

/** Fills a field the way typing does, so that the page notices. */
const type = (run, selector, text) => run(`const e = document.querySelector('${selector}'); e.value = ${JSON.stringify(text)}; e.dispatchEvent(new Event('input', { bubbles: true }))`)
const says = (run, text) => eventually(text, () => run(`return document.body.innerText.includes(${JSON.stringify(text)})`))
const click = (run, label) => run(`[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`)

try {
  await open(env, async ({ run, picture, resize }) => {
    await type(run, 'input[name=address]', address)
    await type(run, 'input[name=code]', code)
    await click(run, 'Connect')
    await says(run, 'Signed in as')
    await eventually('a running model', () => run("return !!document.querySelector('.dot.on')"))
    await type(run, 'textarea', 'Which model fits 128 GB best?')
    await click(run, 'Send')
    await eventually('a whole reply', () => run("return !!document.querySelector('.it .md') && [...document.querySelectorAll('.it button')].some((b) => b.textContent === 'Try again')"))
    await eventually('the chat in the list', () => run("return document.querySelectorAll('.side .item').length === 1"))
    assert.deepEqual(await run("return [...document.querySelectorAll('.err')].map((e) => e.textContent)"), [])
    await picture('chat')
    await resize(360, 640)
    await eventually('a narrow window', () => run('return innerWidth === 360'))
    assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, 'scrolls sideways')
    await picture('chat-narrow')
    await resize(1000, 700)
    // A project: its instructions and a file, and a chat in it.
    await click(run, '+ New project')
    await type(run, 'dialog input', 'Home server')
    await click(run, 'Create')
    await says(run, 'Instructions')
    await click(run, 'Edit')
    await type(run, 'dialog textarea', 'Answer briefly.')
    await click(run, 'Save')
    await says(run, 'Answer briefly.')
    await run(`const d = new DataTransfer(); d.items.add(new File(['128 GB'], 'hardware.md')); const i = document.querySelector('input[type=file]'); i.files = d.files; i.dispatchEvent(new Event('change', { bubbles: true }))`)
    await says(run, 'hardware.md')
    assert.equal(await run("const l = document.querySelector('.log'); return l.scrollWidth <= l.clientWidth"), true, 'the project scrolls sideways')
    await picture('project')
    await resize(360, 640)
    await eventually('a narrow window', () => run('return innerWidth === 360'))
    assert.equal(await run('return document.documentElement.scrollWidth <= innerWidth'), true, 'scrolls sideways')
    await picture('project-narrow')
    await type(run, 'textarea[aria-label=Message]', 'What machine is this?')
    await click(run, 'Send')
    await eventually('a whole reply', () => run("return !!document.querySelector('.it .md') && [...document.querySelectorAll('.it button')].some((b) => b.textContent === 'Try again')"))
    await eventually('the chat in its project', () => run("return [...document.querySelectorAll('.side .item.inside')].length === 1"))
    assert.deepEqual(await run("return [...document.querySelectorAll('.err')].map((e) => e.textContent)"), [])
  })
  // Started again, it is still paired and has the chat.
  await open(env, async ({ run, picture }) => {
    await says(run, 'Signed in as')
    await run("[...document.querySelectorAll('.item .title')].find((b) => b.textContent.startsWith('Which model')).click()")
    await says(run, 'Which model fits 128 GB best?')
    await eventually('the reply', () => run("return !!document.querySelector('.it .md')"))
    await picture('again')
    // The project is halOS's, so it is there after a restart too.
    await click(run, 'Home server')
    await says(run, 'hardware.md')
    await says(run, 'What machine is this?')
    await click(run, 'Sign out')
    await run("document.querySelector('dialog .p').click()")
    await says(run, 'Connect to your halOS')
  })
  console.log('The app pairs, chats and signs out.')
} finally {
  rmSync(home, { recursive: true, force: true })
}
