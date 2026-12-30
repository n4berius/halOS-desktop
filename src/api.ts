// What the window asks the app, which asks halOS. See src-tauri/src/commands.rs.
import { Channel, invoke } from '@tauri-apps/api/core'

export interface Where { hostname: string; address: string }
export interface Status {
  user: { name: string; role: 'admin' | 'user' }
  version: string
  hostname: string
  /** The model's name. None: no model was chosen. */
  model: string | null
  running: boolean
  /** This app may open halOS's web page. halOS before 0.2.9 doesn't say. */
  manage?: boolean
}
export interface SavedChat { id: string; title: string; updated: number }
/** A message as halOS keeps it, the same as its web page writes. */
export interface Message {
  role: 'user' | 'assistant'
  text: string
  thinking: string
  images?: string[]
  files?: { parts: ({ text: string } | { image: string })[] }[]
  error?: string
  stopped?: boolean
  cut?: boolean
}
export interface Problem { message: string; unpaired: boolean }
/** A line of the reply, word that it comes again from its start, or its end with what went wrong. */
export type Piece = { line: string } | { again: true } | { end: string | null }
/** A reply's name, which halOS keeps it by, and its chat. */
export interface Named { id: string; chat: string }

/** Set by the app: what to do when halOS doesn't know this app any more. */
export const on = { unpaired: () => {} }

async function ask<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (e) {
    const problem = e as Problem
    if (problem.unpaired) on.unpaired()
    throw new Error(problem.message ?? String(e))
  }
}

export const api = {
  paired: () => ask<Where | null>('paired'),
  pair: (address: string, code: string) => ask<void>('pair', { address, code }),
  unpair: () => ask<void>('unpair'),
  /** halOS's own web page, in a window or screen of its own. */
  manage: () => ask<void>('manage'),
  /** Only on a phone. No text: the person went back. */
  scan: () => invoke<{ text?: string }>('plugin:halos-android|scan'),
  status: () => ask<Status>('status'),
  chats: () => ask<SavedChat[]>('chats'),
  chat: (id: string) => ask<{ messages: Message[] }>('chat', { id }),
  save: (id: string, title: string, messages: Message[], owner: string) => ask<void>('save_chat', { id, title, messages, owner }),
  remove: (id: string) => ask<void>('delete_chat', { id }),
  /** No messages: takes up a reply that halOS went on writing. */
  send: (number: number, name: Named, messages: unknown[] | null, line: (p: Piece) => void) => {
    const to = new Channel<Piece>()
    to.onmessage = line
    return ask<void>('send', { number, ...name, messages, to })
  },
  stop: (number: number) => ask<void>('stop', { number }),
  /** The app was away: its connections may be dead. */
  wake: () => ask<void>('wake'),
  waiting: () => ask<Named[]>('waiting'),
}
