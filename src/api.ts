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
  /** How many tokens the running model holds at once. Not every engine says. */
  context?: number | null
}
export interface ToolServers {
  servers: { id: string; name: string; url: string; command: string }[]
  skills: { id: string; name: string; description: string }[]
  on: Record<string, string[]>
}
/** A tool of a server that the project has on, or one of its skills to read. */
export interface Offered { server: string; serverName: string; name: string; description?: string; parameters: unknown; skill?: boolean }
/** A folder that Code Mode may look into, with its chats. */
export interface CodeFolder { id: string; path: string; chats: { id: string; title: string; updated: number }[] }
export interface SavedChat { id: string; title: string; updated: number; project?: string }
export interface ProjectName { id: string; name: string; updated: number }
/** Instructions and text files that go with every chat of the project. halOS keeps them. */
export interface Project { name: string; instructions: string; files: { name: string; text: string }[] }
/** A message as halOS keeps it, the same as its web page writes. */
export interface Message {
  role: 'user' | 'assistant'
  text: string
  thinking: string
  images?: string[]
  files?: { parts: ({ text: string } | { image: string })[] }[]
  /** The tools the model used for this reply. */
  tools?: { server: string; name: string; args: string; result: string }[]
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
  save: (id: string, title: string, messages: Message[], owner: string, project?: string) => ask<void>('save_chat', { id, title, messages, owner, project }),
  remove: (id: string) => ask<void>('delete_chat', { id }),
  projects: () => ask<ProjectName[]>('projects'),
  project: (id: string) => ask<Project>('project', { id }),
  saveProject: (id: string, project: Project, owner: string) => ask<void>('save_project', { id, project, owner }),
  removeProject: (id: string) => ask<void>('delete_project', { id }),
  /** No messages: takes up a reply that halOS went on writing. */
  // Code Mode, on a computer only. A phone has none of these.
  codeFolders: () => ask<CodeFolder[]>('code_folders'),
  codeOpen: (id: string) => ask<string | null>('code_open', { id }),
  codeClose: (folder: string) => ask<void>('code_close', { folder }),
  codeChat: (folder: string, chat: string) => ask<{ messages: Message[]; changed: number }>('code_chat', { folder, chat }),
  codeSave: (folder: string, chat: string, title: string, messages: Message[]) => ask<void>('code_save', { folder, chat, title, messages }),
  codeDelete: (folder: string, chat: string) => ask<void>('code_delete', { folder, chat }),
  codeTool: (folder: string, chat: string, tool: string, args: unknown) => ask<string>('code_tool', { folder, chat, tool, args }),
  codeStop: (chat: string) => ask<void>('code_stop', { chat }),
  codeUndo: (folder: string, chat: string) => ask<number>('code_undo', { folder, chat }),
  toolServers: () => ask<ToolServers>('tool_servers'),
  addToolServer: (id: string, name: string, at: string) => ask<void>('add_tool_server', { id, name, at }),
  addSkill: (id: string, file: string, text: string) => ask<void>('add_skill', { id, file, text }),
  removeToolServer: (id: string) => ask<void>('remove_tool_server', { id }),
  switchToolServer: (project: string, id: string, on: boolean) => ask<void>('switch_tool_server', { project, id, on }),
  projectTools: (project: string) => ask<Offered[]>('project_tools', { project }),
  useTool: (server: string, name: string, args: unknown) => ask<string>('use_tool', { server, name, args }),
  send: (number: number, name: Named, messages: unknown[] | null, tools: unknown[] | null, line: (p: Piece) => void) => {
    const to = new Channel<Piece>()
    to.onmessage = line
    return ask<void>('send', { number, ...name, messages, tools, to })
  },
  stop: (number: number) => ask<void>('stop', { number }),
  /** The app was away: its connections may be dead. */
  wake: () => ask<void>('wake'),
  waiting: () => ask<Named[]>('waiting'),
}
