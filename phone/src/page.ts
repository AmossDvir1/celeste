/*
 * A web page the assistant made, made ready to be shown inside the app (FileViewer.tsx). The app's own page can approve things and talk to
 * Android, so this one is kept away from it twice: its frame is sandboxed (an origin of its own, so nothing of the app is in reach), and the
 * policy below lets it load from the web over https but nothing from this phone or from the Wi-Fi it is on.
 */

const POLICY = "default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; object-src 'none'; frame-src https: blob: data:; form-action https:; base-uri 'none'"

/** What the parts of one page may add up to, in number and each in size. */
const MAX_PARTS = 24
export const PART_MAX_BYTES = 4 * 1_048_576

/**
 * Runs first in the page. A sandboxed page has no storage, and a page that asks for it stops with an error: it gets one that lasts as long as it
 * is open. A link to the web is handed to the app, which opens it in the browser: the frame itself never leaves the page.
 */
const FIRST = `(() => {
  for (const name of ['localStorage', 'sessionStorage']) {
    try { void window[name] } catch {
      const m = new Map()
      Object.defineProperty(window, name, { value: {
        getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
        setItem: (k, v) => void m.set(String(k), String(v)),
        removeItem: (k) => void m.delete(String(k)),
        clear: () => m.clear(),
        key: (i) => [...m.keys()][i] ?? null,
        get length() { return m.size }
      } })
    }
  }
  addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!a || e.defaultPrevented || a.getAttribute('href').startsWith('#')) return
    e.preventDefault()
    if (/^https?:/i.test(a.href)) parent.postMessage({ celestePage: 'open', url: a.href }, '*')
  })
})()`

/** The path in the chat's folder that a page at `page` means by `ref`, or null for anything that is not a file beside it. */
export function besidePage(page: string, ref: string): string | null {
  const r = ref.trim()
  if (!r || r.startsWith('#') || r.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(r)) return null
  try {
    const dir = page.slice(0, page.lastIndexOf('/') + 1)
    const at = new URL(r, `http://page/${dir.split('/').map(encodeURIComponent).join('/')}`)
    return decodeURIComponent(at.pathname.slice(1)) || null
  } catch {
    return null
  }
}

const dataUrl = (blob: Blob, mime: string) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).replace(/^data:[^,;]*/, `data:${mime}`))
    r.onerror = () => reject(new Error('The page could not be read.'))
    r.readAsDataURL(blob)
  })

const MIME: Record<string, string> = { js: 'text/javascript', mjs: 'text/javascript', mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg' }
const mimeOf = (path: string, blob: Blob) => MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()] ?? (blob.type || 'application/octet-stream')

/** The page as one document: its styles, scripts and pictures from the same folder are put into it. `load` gives null for a file that is not there. */
export async function wholePage(html: string, path: string, load: (path: string) => Promise<Blob | null>): Promise<string> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  for (const meta of doc.querySelectorAll('meta[http-equiv]')) if (/^refresh$/i.test(meta.getAttribute('http-equiv') ?? '')) meta.remove()
  for (const base of doc.querySelectorAll('base')) base.remove()

  const wanted: { el: Element; attr: 'href' | 'src'; at: string }[] = []
  for (const el of doc.querySelectorAll('link[href], script[src], img[src], source[src], video[src], audio[src]')) {
    const attr = el.localName === 'link' ? 'href' : 'src'
    if (el.localName === 'link' && !/\bstylesheet\b/i.test(el.getAttribute('rel') ?? '')) continue
    const at = besidePage(path, el.getAttribute(attr) ?? '')
    if (at) wanted.push({ el, attr, at })
  }
  await Promise.all(
    wanted.slice(0, MAX_PARTS).map(async ({ el, attr, at }) => {
      const blob = await load(at).catch(() => null)
      if (!blob) return
      el.removeAttribute('integrity')
      el.removeAttribute('crossorigin')
      if (el.localName === 'link') {
        const style = doc.createElement('style')
        style.textContent = await blob.text()
        const media = el.getAttribute('media')
        if (media) style.setAttribute('media', media)
        el.replaceWith(style)
      } else el.setAttribute(attr, await dataUrl(blob, mimeOf(at, blob)))
    })
  )

  const first = doc.createElement('script')
  first.textContent = FIRST
  const policy = doc.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', POLICY)
  doc.head.prepend(policy, first)
  return `<!doctype html>\n${doc.documentElement.outerHTML}`
}
