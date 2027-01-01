// Takes the pictures in docs/images from the app's own page, with sample data in place of the Rust
// side and halOS. Run it again after the look changes, and commit what it writes.
// Needs `npm ci`, and Playwright (`npm install -g playwright` and `npx playwright install chromium`).
//
//   node tests/pictures.mjs
import { execSync, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'

const require = createRequire(import.meta.url)
let playwright
try { playwright = require('playwright') } catch { playwright = require(execSync('npm root -g').toString().trim() + '/playwright') }

const BASE = 'http://localhost:1420'

const reply = `Here is a plan for the weekend, built around the weather:

- **Saturday morning:** the market, before it gets busy
- **Saturday afternoon:** repot the herbs on the balcony
- **Sunday:** the lake walk, about two hours

Do you want a shopping list for the market?`

const sample = (phone) => ({
  paired: { hostname: 'halos', address: 'halos.local' },
  status: { user: { name: 'sam', role: 'admin' }, version: '0.3.9', hostname: 'halos', model: 'Qwen3.8-Flash-Next', running: true, manage: true, context: 131072 },
  chats: [
    { id: 'weekend', title: 'Plan my weekend', updated: 5 },
    { id: 'bread', title: 'A simple sourdough recipe', updated: 4 },
    { id: 'letter', title: 'Letter to the landlord', updated: 3 },
    { id: 'plants', title: 'Why are the leaves yellow?', updated: Date.parse('2026-12-28') / 1000, project: 'garden' },
  ],
  chat: { messages: [{ role: 'user', text: 'Plan my weekend. It rains on Saturday evening.', thinking: '' }, { role: 'assistant', text: reply, thinking: '' }] },
  projects: [{ id: 'garden', name: 'Balcony garden', updated: 1 }],
  project: { name: 'Balcony garden', instructions: 'A south-facing balcony, 4 by 1 metres. Suggest plants that cope with sun and wind.', files: [{ name: 'what-grows-now.txt', text: 'Basil, thyme, rosemary, two tomato plants.' }] },
  code_folders: phone ? null : [{ id: 'site', path: '/home/sam/projects/photo-site', chats: [{ id: 'fix', title: 'Fix the gallery on phones', updated: 1 }] }],
  code_chat: { changed: 1, messages: [
    { role: 'user', text: 'The photos overlap on my phone. Can you fix it?', thinking: '' },
    { role: 'assistant', thinking: '', text: 'The gallery had a fixed width of 300 pixels for each photo. It now fits as many columns as there is room for, so on a phone you get one.', tools: [
      { server: 'code', name: 'read_file', args: '{"path":"style.css"}', result: '…' },
      { server: 'code', name: 'edit_file', args: '{"path":"style.css"}', result: 'Changed.' },
    ] },
  ] },
  tool_servers: { servers: [], skills: [], on: {} },
  project_tools: [],
  waiting: [],
})

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: ['ignore', 'ignore', 'inherit'] })
let browser
try {
  for (let i = 0; !(await fetch(BASE).then((r) => r.ok, () => false)); i++) {
    if (i > 100 || vite.exitCode !== null) throw new Error('The page did not start. Did you run npm ci?')
    await sleep(200)
  }
  browser = await playwright.chromium.launch()
  const blank = await browser.newPage()
  // WebP keeps the repository small, and the browser can write it.
  const save = async (name, png) => {
    const url = await blank.evaluate(async (data) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + data
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
      canvas.getContext('2d').drawImage(image, 0, 0)
      return canvas.toDataURL('image/webp', 0.9)
    }, png.toString('base64'))
    writeFileSync(`docs/images/${name}.webp`, Buffer.from(url.split(',')[1], 'base64'))
    console.log(name)
  }
  const take = async (name, phone, go, dark = false) => {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1200, height: 760 }, deviceScaleFactor: 2, hasTouch: phone, isMobile: phone, colorScheme: dark ? 'dark' : 'light' })
    await context.addInitScript((data) => {
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 0,
        invoke: async (command) => {
          if (command in data && data[command] !== null) return data[command]
          if (command === 'wake') return
          throw { message: 'The sample data has no ' + command, unpaired: false }
        },
      }
    }, sample(phone))
    const page = await context.newPage()
    await page.goto(BASE)
    await page.getByRole('heading', { level: 1 }).waitFor()
    await go(page)
    await page.waitForTimeout(500)
    await page.evaluate(() => document.fonts.ready)
    await save(name, await page.screenshot())
    await context.close()
  }
  const open = (title) => async (page) => page.getByRole('button', { name: title, exact: true }).click()

  await take('chat', false, open('Plan my weekend'))
  await take('project', false, open('Balcony garden'))
  await take('code', false, open('~/projects/photo-site'))
  await take('phone-chat', true, async (page) => {
    await open('Chats')(page)
    await open('Plan my weekend')(page)
  })
  await take('phone-chats', true, open('Chats'))
  await take('phone-project', true, async (page) => {
    await open('Chats')(page)
    await open('Balcony garden')(page)
  })
} finally {
  await browser?.close()
  vite.kill()
}
