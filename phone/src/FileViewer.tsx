import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ExternalLink, LoaderCircle, RotateCw, X } from 'lucide-react'
import { canOpenFile, formatBytes } from '@shared/produced'
import { MarkdownImage, ZoomImage, fetchChatFile, nameOf, viewKind } from './Files'
import { isNative, openWith } from './native'
import { PART_MAX_BYTES, wholePage } from './page'
import { useApp } from './store'

/*
 * A file of a chat, full screen: a picture to zoom, a web page that runs in a frame of its own, words and code to read. Anything else is handed to
 * an app the person picks. It is fetched part by part with a progress bar.
 */

/** More than this is not shown as words: the phone would take long to lay it out. */
const TEXT_MAX = 600_000

type Load =
  | { phase: 'loading'; done: number }
  | { phase: 'ready'; blob: Blob; url: string; text: string }
  | { phase: 'failed'; message: string }

export function FileViewer() {
  const viewing = useApp((s) => s.viewing)
  const setViewing = useApp((s) => s.setViewing)
  const [load, setLoad] = useState<Load>({ phase: 'loading', done: 0 })
  const [attempt, setAttempt] = useState(0)
  const [bar, setBar] = useState(true)

  useEffect(() => {
    if (!viewing) return
    setBar(true)
    setLoad({ phase: 'loading', done: 0 })
    const { sessionId, file } = viewing
    const kind = viewKind(nameOf(file.path))
    const ctl = new AbortController()
    let url = ''
    const start = async () => {
      const blob = await fetchChatFile(sessionId, file.path, file.size, (done) => setLoad({ phase: 'loading', done }), ctl.signal, { keep: kind === 'picture' })
      let text = ''
      let shown = blob
      if (kind === 'page') {
        // The files beside it are fetched too, so a page with its styles in a file of their own looks as it should.
        const page = await wholePage(await blob.text(), file.path, (at) => fetchChatFile(sessionId, at, 0, () => undefined, ctl.signal, { max: PART_MAX_BYTES }))
        shown = new Blob([page], { type: 'text/html;charset=utf-8' })
      } else if (kind === 'markdown' || kind === 'text') text = await blob.text()
      if (ctl.signal.aborted) return
      url = URL.createObjectURL(shown)
      setLoad({ phase: 'ready', blob, url, text })
      if (kind === 'other') void handOver(nameOf(file.path), blob)
    }
    start().catch((err: unknown) => {
      if (!ctl.signal.aborted) setLoad({ phase: 'failed', message: err instanceof Error ? err.message : 'The file could not be fetched.' })
    })
    return () => {
      ctl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [viewing, attempt])

  if (!viewing) return null
  const name = nameOf(viewing.file.path)
  const kind = viewKind(name)
  const ready = load.phase === 'ready' ? load : null
  // A picture has the whole screen, and its bar goes away. Everything else starts under the bar.
  const over = kind === 'picture'
  return createPortal(
    <div className={`viewer${over ? '' : ' paged'}`} role="dialog" aria-label={name}>
      <div className={`viewer-bar${bar || !ready || !over ? '' : ' hide'}`}>
        <div className="grow">
          <div className="l">{name}</div>
          <div className="d">{formatBytes(viewing.file.size)}</div>
        </div>
        {ready && isNative && canOpenFile(name) && (
          <button className="iconbtn" aria-label="Open with another app" onClick={() => void handOver(name, ready.blob)}>
            <ExternalLink size={20} />
          </button>
        )}
        <button className="iconbtn" aria-label="Close" onClick={() => setViewing(null)}>
          <X size={22} />
        </button>
      </div>
      {ready && kind === 'picture' && <ZoomImage src={ready.url} alt={name} onTap={() => setBar((b) => !b)} />}
      {ready && kind === 'page' && <PageFrame url={ready.url} name={name} />}
      {ready && (kind === 'markdown' || kind === 'text') && <Words text={ready.text} markdown={kind === 'markdown'} />}
      {ready && kind === 'other' && (
        <div className="viewer-msg">
          <div>{isNative ? 'This kind of file opens in another app.' : 'This kind of file opens on the computer.'}</div>
          {isNative && (
            <button className="btn primary" onClick={() => void handOver(name, ready.blob)}>
              <ExternalLink size={16} /> Open with another app
            </button>
          )}
        </div>
      )}
      {load.phase === 'loading' && (
        <div className="viewer-msg">
          <LoaderCircle className="spin" size={26} />
          <div>{load.done > 0 ? `Fetching ${Math.round(load.done * 100)}%` : 'Fetching from the computer'}</div>
          <div className="viewer-track">
            <div className="viewer-fill" style={{ width: `${Math.max(4, load.done * 100)}%` }} />
          </div>
        </div>
      )}
      {load.phase === 'failed' && (
        <div className="viewer-msg">
          <div>{load.message}</div>
          <button className="btn" onClick={() => setAttempt((n) => n + 1)}>
            <RotateCw size={16} /> Try again
          </button>
        </div>
      )}
    </div>,
    document.body
  )
}

async function handOver(name: string, blob: Blob): Promise<void> {
  try {
    await openWith(name, viewKind(name) === 'text' || viewKind(name) === 'markdown' ? 'text/plain' : '', blob)
  } catch (err) {
    useApp.getState().say(err instanceof Error && err.message ? err.message : 'No app could open this file.')
  }
}

/** The page, in a sandboxed frame (see page.ts for what it may do). Its links open in the browser, and only right after a tap. */
function PageFrame({ url, name }: { url: string; name: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const d = e.data as { celestePage?: unknown; url?: unknown } | null
      if (e.source !== frame.current?.contentWindow || d?.celestePage !== 'open' || typeof d.url !== 'string') return
      if (/^https?:\/\//i.test(d.url) && navigator.userActivation?.isActive) window.open(d.url, '_blank', 'noopener,noreferrer')
    }
    addEventListener('message', on)
    return () => removeEventListener('message', on)
  }, [])
  return <iframe ref={frame} className="viewer-page" title={name} src={url} sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer" />
}

function Words({ text, markdown }: { text: string; markdown: boolean }) {
  const cut = text.length > TEXT_MAX
  const shown = cut ? text.slice(0, TEXT_MAX) : text
  return (
    <div className="viewer-words">
      {markdown ? (
        <div className="m-ai">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: MarkdownImage, a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>
            {shown}
          </ReactMarkdown>
        </div>
      ) : (
        <pre>{shown || '(empty)'}</pre>
      )}
      {cut && <div className="notice">Only the beginning is shown.</div>}
    </div>
  )
}
