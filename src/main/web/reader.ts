import { BrowserWindow, session, type Session } from 'electron'
import { bytesOf, firstBytes, isInsideAddress, isInsideHost, parseUrl, type SearchEngine, type WebFound, type WebPage } from '@shared/browser'

/*
 * Looking something up for an assistant, out of sight (docs/plans/VOICE_CONTROL_PLAN.md, section 18). A search and a page are opened in a hidden page of
 * Chromium, because many sites show nothing without their scripts, and are read as text. That page has nothing of the person's: no cookies, no sign-ins,
 * and nothing is kept. It opens only public addresses, presses nothing and downloads nothing. A search page that asks whether somebody is a robot is left
 * alone, and the next one is asked.
 */

const PARTITION = 'web-lookup'
const LOAD_MS = 12_000
/** How long a page that can be read already may go on loading. */
const REST_MS = 2_500
const SETTLE_MS = 5_000
const MOST_PAGES = 3
/** Copilot puts an answer of 25 KB in a file and reads that in pieces, which took three more steps and 7 seconds. In Hebrew or Greek a letter is two bytes. */
const MOST_TEXT = 14_000
const MOST_LINKS = 4_000
/** A page with so much on it can be read before its scripts are done: some news sites need 7 seconds and more for those. */
const ENOUGH = 2_500
/** And it has to stay the same for so many looks. */
const SAME = { everyMs: 250, times: 3 }
const WORLD = 991

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ENGINES: Record<Exclude<SearchEngine, 'google'>, { name: string; url: string; read: string }> = {
  duckduckgo: {
    name: 'DuckDuckGo',
    url: 'https://duckduckgo.com/?q=',
    read: `[...document.querySelectorAll('article[data-testid="result"]')].map((r) => {
      const a = r.querySelector('a[data-testid="result-title-a"]')
      return a && { title: a.innerText, url: a.href, text: r.querySelector('[data-result="snippet"]')?.innerText ?? '' }
    })`
  },
  bing: {
    name: 'Bing',
    url: 'https://www.bing.com/search?q=',
    // Its links go over Bing, with the address in them.
    read: `[...document.querySelectorAll('li.b_algo')].map((r) => {
      const a = r.querySelector('h2 a')
      if (!a) return null
      let url = a.href
      try {
        const u = new URL(url).searchParams.get('u')
        if (u?.startsWith('a1')) url = decodeURIComponent(escape(atob(u.slice(2).replace(/-/g, '+').replace(/_/g, '/'))))
      } catch {}
      return { title: a.innerText, url, text: r.querySelector('.b_caption p, p')?.innerText ?? '' }
    })`
  }
}

/** What a page says, without its menus where it marks its own main part, and where one can go on from it. */
const READ = `(() => {
  const main = [...document.querySelectorAll('main, [role="main"], article')].sort((a, b) => b.innerText.length - a.innerText.length)[0]
  const from = main && main.innerText.trim().length > 400 ? main : document.body
  const seen = new Set([location.href.split('#')[0]])
  const links = []
  for (const a of document.querySelectorAll('a[href]')) {
    const url = a.href.split('#')[0]
    const text = (a.innerText || a.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
    if (!/^https?:/.test(url) || !text || seen.has(url)) continue
    seen.add(url)
    links.push({ text, url })
  }
  return { url: location.href, title: document.title, text: from?.innerText ?? '', links }
})()`

export class WebReader {
  private open = 0
  private readonly waiting: (() => void)[] = []
  private ses: Session | null = null
  /** What each page that is open was sent, by its site. */
  private readonly kinds = new Map<number, string>()

  /** `standIn`: a server on this computer that plays the search page and the sites, for the app checks. */
  constructor(private readonly standIn = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env['CELESTE_WEB_STAND_IN'] ?? '') ? (process.env['CELESTE_WEB_STAND_IN'] as string) : '') {}

  private inHere(url: URL): boolean {
    return url.origin !== this.standIn && isInsideHost(url.hostname)
  }

  /** `first`: the search page that the person chose for Celeste's browser. Google shows a page without cookies next to nothing, so it is not asked. */
  async search(words: string, first: SearchEngine): Promise<WebFound> {
    const order = first === 'bing' ? [ENGINES.bing, ENGINES.duckduckgo] : [ENGINES.duckduckgo, ENGINES.bing]
    return this.page(async (win) => {
      for (const engine of order) {
        const failed = await this.load(win, (this.standIn ? `${this.standIn}/${engine.name}?q=` : engine.url) + encodeURIComponent(words)).then(() => false, () => true)
        if (failed) continue
        const until = Date.now() + SETTLE_MS
        for (;;) {
          const found = ((await this.run(win, engine.read).catch(() => [])) as ({ title: string; url: string; text: string } | null)[]).filter((r) => !!r && /^https?:/.test(r.url) && !!r.title)
          if (found.length || Date.now() > until) {
            if (!found.length) break
            const results = found.slice(0, 10).map((r) => ({ title: tidy(r!.title).slice(0, 200), url: r!.url.slice(0, 1000), text: tidy(r!.text).slice(0, 500) }))
            return { by: engine.name, results }
          }
          await sleep(150)
        }
      }
      throw new Error('No search page gave an answer now. Try again in a moment, or with other words.')
    })
  }

  async read(address: string): Promise<WebPage> {
    const url = parseUrl(address)
    if (!url || !/^https?:$/.test(url.protocol)) throw new Error('That is not the full address of a page, such as https://example.com/hours.')
    if (await this.inside(url)) throw new Error('That address is on this computer or in its own network. Only public pages can be read this way.')
    return this.page(async (win) => {
      const status = await this.load(win, url.toString())
      const until = Date.now() + SETTLE_MS
      let last = -1
      let got = (await this.run(win, READ)) as WebPage
      // Many pages are empty at first, and fill themselves.
      while (Date.now() < until && !(got.text.trim().length > 200 && got.text.length === last)) {
        last = got.text.length
        await sleep(350)
        got = (await this.run(win, READ)) as WebPage
      }
      const text = got.text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*(\n\s*)*/g, '\n\n').trim()
      if (status >= 400) throw new Error(`The site answers ${status}${status === 404 ? ': there is no such page. Do not guess addresses: search, or start at its first page' : ''}.`)
      const part = firstBytes(text, MOST_TEXT)
      let room = MOST_LINKS
      const links = got.links.slice(0, 60).filter((l) => (room -= bytesOf(l.text) + bytesOf(l.url) + 5) >= 0)
      return { url: got.url, title: tidy(got.title).slice(0, 300), text: part, ...(text.length > part.length ? { cut: text.length - part.length } : {}), links }
    })
  }

  // --- the hidden page --------------------------------------------------------------------------------

  /** A name can also lead inside. */
  private async inside(url: URL): Promise<boolean> {
    if (this.inHere(url)) return true
    if (url.origin === this.standIn) return false
    const found = await this.session().resolveHost(url.hostname.replace(/^\[|\]$/g, '')).catch(() => null)
    return !!found?.endpoints.some((e) => isInsideAddress(e.address))
  }

  private session(): Session {
    if (this.ses) return this.ses
    const ses = (this.ses = session.fromPartition(PARTITION))
    ses.setPermissionRequestHandler((_wc, _what, answer) => answer(false))
    ses.setPermissionCheckHandler(() => false)
    ses.on('will-download', (e) => e.preventDefault())
    ses.webRequest.onBeforeRequest((d, answer) => {
      const u = parseUrl(d.url)
      const outside = !!u && (/^(https?|wss?):$/.test(u.protocol) ? !this.inHere(u) : /^(data|blob|about):$/.test(u.protocol))
      answer({ cancel: !outside || d.resourceType === 'image' || d.resourceType === 'media' || d.resourceType === 'font' })
    })
    ses.webRequest.onHeadersReceived((d, answer) => {
      if (d.resourceType === 'mainFrame' && d.webContentsId !== undefined) this.kinds.set(d.webContentsId, String(Object.entries(d.responseHeaders ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.[0] ?? ''))
      answer({})
    })
    return ses
  }

  private async page<T>(run: (win: BrowserWindow) => Promise<T>): Promise<T> {
    if (this.open >= MOST_PAGES) await new Promise<void>((r) => this.waiting.push(r))
    this.open++
    let win: BrowserWindow | null = null
    let id = -1
    try {
      win = new BrowserWindow({
        show: false,
        width: 1200,
        height: 1600,
        skipTaskbar: true,
        focusable: false,
        webPreferences: { session: this.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, disableDialogs: true, spellcheck: false }
      })
      const wc = win.webContents
      id = wc.id
      wc.setAudioMuted(true)
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      return await run(win)
    } finally {
      if (win && !win.isDestroyed()) win.destroy()
      this.kinds.delete(id)
      this.open--
      const next = this.waiting.shift()
      if (next) next()
      else if (!this.open) void this.ses?.clearStorageData().catch(() => undefined)
    }
  }

  /** Gives the site's answer (200, 404). A page that goes on loading for ever is read as far as it is. */
  private async load(win: BrowserWindow, url: string): Promise<number> {
    let status = 0
    win.webContents.on('did-navigate', (_e, _url, code) => (status = code))
    const there = new Promise<string>((r) => win.webContents.once('dom-ready', () => setTimeout(() => r('loaded'), REST_MS)))
    const over = { yes: false }
    const how = await Promise.race([win.loadURL(url).then(() => 'loaded', (err: Error) => err.message), there, this.enough(win, over).then(() => 'loaded'), sleep(LOAD_MS).then(() => 'late')])
    over.yes = true
    // Electron runs nothing in a page of its own accord before that has stopped loading, which some never do.
    if (!win.isDestroyed() && win.webContents.isLoadingMainFrame()) win.webContents.stop()
    const kind = this.kinds.get(win.webContents.id) ?? ''
    if (kind && !/^(text\/|application\/(xhtml|json|xml))/i.test(kind)) throw new Error(`That is not a page but a file (${kind.split(';')[0]}). Get it with a command, or open it in the browser.`)
    if (how !== 'loaded' && !status) throw new Error(how === 'late' ? 'The site did not answer in time.' : `The site could not be reached (${/ERR_\w+/.exec(how)?.[0] ?? 'no answer'}).`)
    return status
  }

  /** Is done when a good part of the text is there and grows no more. Only the length of it is asked for, and nothing else the page says is believed. */
  private async enough(win: BrowserWindow, over: { yes: boolean }): Promise<void> {
    await new Promise<void>((r) => win.webContents.once('did-navigate', () => r()))
    for (let last = -1, same = 0; same < SAME.times; ) {
      await sleep(SAME.everyMs)
      if (over.yes || win.isDestroyed()) return new Promise(() => undefined)
      const now: unknown = await Promise.race([win.webContents.mainFrame.executeJavaScript('document.body ? document.body.innerText.length : 0').catch(() => 0), sleep(1_000).then(() => 0)])
      same = typeof now === 'number' && now >= ENOUGH && now === last ? same + 1 : 0
      last = typeof now === 'number' ? now : -1
    }
  }

  private run(win: BrowserWindow, code: string): Promise<unknown> {
    return win.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code }])
  }
}

const tidy = (s: string) => s.replace(/\s+/g, ' ').trim()
