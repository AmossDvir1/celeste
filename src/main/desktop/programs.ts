import { execFile, spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProgramResult } from '@shared/desktop'
import { isOfSite, nearest } from '@shared/names'

/*
 * The programs that are installed, for an assistant that has to open one. They are those of the Start menu: what a person would find there by typing
 * a name, and nothing else (no path, no address, no arguments), so opening one is no more than a click on it.
 *
 * The shortcuts are files and are read at once. Programs from the Microsoft Store have none: Windows is asked for those, which can take a slow computer
 * several seconds, so it is done once and ahead of time.
 */

export interface Program {
  /** A shortcut's path, or "app:" and the name that Windows knows it by. */
  id: string
  name: string
}

const plain = (s: string) => s.normalize('NFC').replace(/[®™©]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * The program that a name means: the one called so, or else the shortest name that begins with it, or else the shortest with all its words, or else the
 * only one that sounds like it. When none fits, the answer names a few that come near, so the next try is not a guess.
 */
export function findProgram(name: string, all: Program[]): ProgramResult {
  const want = plain(name).replace(/\.(exe|lnk)$/, '')
  const words = want.split(' ').filter(Boolean)
  if (!words.length) return { ok: false, reason: 'Give the name of a program.' }
  const shortest = (list: Program[]) => [...list].sort((a, b) => a.name.length - b.name.length)[0]
  const found =
    all.find((p) => plain(p.name) === want) ??
    shortest(all.filter((p) => plain(p.name).startsWith(`${want} `))) ??
    shortest(all.filter((p) => plain(p.name).startsWith(want))) ??
    shortest(all.filter((p) => words.every((w) => plain(p.name).includes(w))))
  if (found) return { ok: true, id: found.id, name: found.name }
  const heard = nearest(name, all.map((p) => p.name))
  const sounds = heard.sure ? all.find((p) => p.name === heard.near[0]) : undefined
  if (sounds) return { ok: true, id: sounds.id, name: sounds.name }
  const near = [...new Set([...heard.near, ...all.filter((p) => words.some((w) => w.length > 2 && plain(p.name).includes(w))).map((p) => p.name)])].slice(0, 6)
  return { ok: false, ...(near.length ? { near: true as const } : {}), reason: `No program called “${name}” is in the Start menu.${near.length ? ` Near it: ${near.join(', ')}.` : ' It may not be installed, or have another name.'}` }
}

/** Every shortcut under a folder, without help files and links to web pages. */
async function shortcuts(folder: string | undefined): Promise<Program[]> {
  if (!folder) return []
  const files = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])
  return files.filter((f) => f.isFile() && /\.lnk$/i.test(f.name)).map((f) => ({ id: join(f.parentPath, f.name), name: f.name.slice(0, -4) }))
}

function storeApps(): Promise<Program[]> {
  const powershell = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = '[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress'
  return new Promise((resolve) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 40_000, maxBuffer: 4_000_000 }, (err, stdout) => {
      if (err) return resolve([])
      try {
        const list = JSON.parse(stdout.replace(/^\uFEFF/, '')) as { Name?: unknown; AppID?: unknown }[]
        // Those from the Store have a "!" in their id. The others are the shortcuts again, and some are web pages.
        resolve((Array.isArray(list) ? list : [list]).flatMap((a) => (typeof a.Name === 'string' && typeof a.AppID === 'string' && /^[\w.-]+![\w.-]+$/.test(a.AppID) ? [{ id: `app:${a.AppID}`, name: a.Name }] : [])))
      } catch {
        resolve([])
      }
    })
  })
}

const FRESH_MS = 10 * 60_000
const STORE_MS = 300

export class Programs {
  private store: { at: number; list: Promise<Program[]> } | null = null
  private menu: { at: number; list: Promise<Program[]> } | null = null
  /** What was found, by its id: only these can be started. */
  private readonly known = new Map<string, Program>()

  /** Asks Windows for the programs from the Store now, so that nobody waits for it later. */
  prepare(): Promise<Program[]> {
    if (!this.store || Date.now() - this.store.at > FRESH_MS) this.store = { at: Date.now(), list: storeApps() }
    return this.store.list
  }

  /** The shortcuts. Read again after a while, and when something was not among them: it may have been installed just now. */
  files(again = false): Promise<Program[]> {
    const inMenu = (root: string | undefined) => root && join(root, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    if (again || !this.menu || Date.now() - this.menu.at > FRESH_MS) {
      this.menu = { at: Date.now(), list: Promise.all([shortcuts(inMenu(process.env['APPDATA'])), shortcuts(inMenu(process.env['ProgramData']))]).then((all) => all.flat()) }
    }
    return this.menu.list
  }

  async find(name: string): Promise<ProgramResult> {
    const store = this.prepare()
    const exactly = (list: Program[]) => list.find((p) => plain(p.name) === plain(name))
    const before = this.menu?.list
    let files = await this.files()
    // The Store is waited for only when the shortcuts have nothing of that very name.
    let exact = exactly(files)
    let found: ProgramResult = exact ? { ok: true, ...exact } : findProgram(name, [...files, ...(await store)])
    if (!found.ok && before) {
      files = await this.files(true)
      exact = exactly(files)
      found = exact ? { ok: true, ...exact } : findProgram(name, [...files, ...(await store)])
    }
    if (found.ok) this.known.set(found.id, found)
    return found
  }

  /** The one that an address stands for. The Store is not waited for: they wait, and the site is there too. */
  async ofSite(parts: string[]): Promise<ProgramResult> {
    const store = await Promise.race([this.prepare(), new Promise<Program[]>((r) => setTimeout(r, STORE_MS, []))])
    const [found] = [...(await this.files()), ...store].filter((p) => isOfSite(p.name, parts)).sort((a, b) => a.name.length - b.name.length)
    if (!found) return { ok: false, reason: 'No program of that name is installed.' }
    this.known.set(found.id, found)
    return { ok: true, ...found }
  }

  /** What a program that was found is called. Undefined for any other: it may not be started. */
  name(id: string): string | undefined {
    return this.known.get(id)?.name
  }

  /** `openFile`: Electron's way to open a file as a double click does. */
  async start(id: string, openFile: (path: string) => Promise<string>): Promise<void> {
    if (!this.known.has(id)) throw new Error('Find the program first.')
    if (!id.startsWith('app:')) {
      const why = await openFile(id)
      if (why) throw new Error(`Windows could not open it: ${why}`)
      return
    }
    const explorer = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'explorer.exe')
    const it = spawn(explorer, [`shell:AppsFolder\\${id.slice(4)}`], { detached: true, stdio: 'ignore' })
    it.on('error', () => undefined)
    it.unref()
  }
}
