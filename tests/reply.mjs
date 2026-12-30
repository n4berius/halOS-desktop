// The app's connection code against a real halOS: a reply goes on when the connection is cut and
// when the app looks again, and chats are saved and deleted. Not part of Checks, which has no
// halOS. Start one that isn't set up yet (in the halOS repository,
// `FAKE_TPS=12 HALOS_LISTEN_APPS=127.0.0.1:8739 dev/run.sh`), and then:
//
//   node tests/reply.mjs
//
// MANAGE=0 pairs an app that may not manage halOS.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'

const HALOS = process.env.HALOS ?? 'http://127.0.0.1:8080'
let cookie = ''
const api = async (method, path, body) => {
  const answer = await fetch(`${HALOS}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-halos': '1', cookie }, body: body && JSON.stringify(body) })
  assert.ok(answer.ok, `${path}: ${answer.status} ${await answer.clone().text()}`)
  cookie = answer.headers.get('set-cookie')?.split(';')[0] ?? cookie
  return answer.json()
}
const until = async (what, check) => {
  for (let i = 0; i < 300; i++) {
    if (await check()) return
    await sleep(500)
  }
  throw new Error(`Gave up waiting for ${what}`)
}

await api('POST', '/setup', { password: 'a password for the test' })
await api('PUT', '/settings', { hf_token: 'hf_test' })
const repo = 'peonist-ai/halogen-qwen3.8-27b-ht4'
await api('POST', '/models/accept', { repo })
const info = await api('GET', '/models/repo?source=huggingface&repo=' + encodeURIComponent(repo))
await api('POST', '/models/download', { source: 'huggingface', repo, files: info.variants[0].files })
await until('the model', async () => (await api('GET', '/overview')).jobs.every((j) => j.state !== 'running'))
const model = (await api('GET', '/models')).installed.find((m) => m.kind === 'main').id
await api('POST', '/engines/halogen/use', { model })
await until('the engine', async () => (await api('GET', '/overview')).engines.find((e) => e.id === 'halogen').state === 'running')
const { code } = await api('POST', '/apps/code', { manage: process.env.MANAGE !== '0' })

// The app reaches halOS through here, so that its connections can be cut.
const open = new Set()
const through = createServer((from) => {
  const on = createConnection(8739, '127.0.0.1')
  const end = () => { from.destroy(); on.destroy(); open.delete(end) }
  open.add(end)
  for (const s of [from, on]) s.on('error', end).on('close', end)
  from.pipe(on).pipe(from)
})
const cut = createServer((s) => { s.destroy(); for (const end of [...open]) end() })
await new Promise((done) => through.listen(0, '127.0.0.1', done))
await new Promise((done) => cut.listen(0, '127.0.0.1', done))
const env = { ...process.env, HALOS_ADDRESS: `127.0.0.1:${through.address().port}`, HALOS_CUT: `127.0.0.1:${cut.address().port}`, HALOS_CODE: code, HALOS_OWNER: 'halos_admin' }
const failed = await new Promise((done) => {
  const child = execFile('cargo', ['test', '-p', 'halos-desktop', '--lib', 'a_reply_survives', '--', '--ignored', '--nocapture'], { env, maxBuffer: 16 << 20 }, done)
  child.stdout.pipe(process.stdout)
  child.stderr.pipe(process.stderr)
})
for (const end of [...open]) end()
through.close()
cut.close()
if (failed) process.exit(1)
console.log('A reply survives a lost connection, and the app saves and deletes chats.')
