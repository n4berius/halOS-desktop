// Opens the built app and looks at its window: does the page show, in the halOS look, at its normal
// size and at the width of a phone? Linux only, after `npm run tauri build`. It needs a display
// (xvfb-run gives one), `tauri-driver` and WebKitWebDriver. See CONTRIBUTING.md.
//
//   xvfb-run -a node tests/window.mjs
//
// The pictures it looks at are kept in test-output/.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { eventually, open, out } from './driver.mjs'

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
    const sticking = await run(`return [...document.querySelectorAll('h1, p, svg, input, button')]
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
    assert.equal(await run("return document.querySelector('h1').textContent"), 'Connect to your halOS')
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
