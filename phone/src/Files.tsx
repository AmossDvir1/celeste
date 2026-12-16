import { useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Archive, ChevronRight, File as FileIcon, FileImage, FileSpreadsheet, FileText, Globe, X } from 'lucide-react'
import { canOpenFile, fileKind, formatBytes, type FileKind, type ProducedFile } from '@shared/produced'
import type { PhoneFilePart } from '@shared/phone'
import { isNative } from './native'
import { useApp } from './store'

/*
 * Files and pictures the assistant made in a chat (docs/PHONE_PLAN.md, "Files and pictures from the agent"). The chat lists them
 * under the answer, and a tap opens one (FileViewer.tsx). The computer sends a file in parts of about 1 MB (`phone.file`), because the relay,
 * the direct link and a Wi-Fi call each refuse one large message, and the phone puts the parts back together here.
 */

const ICON: Record<FileKind, typeof FileText> = { image: FileImage, document: FileText, text: FileText, data: FileSpreadsheet, web: Globe, archive: Archive, other: FileIcon }
export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** A picture the phone can show: the kinds a WebView draws. */
export const isPicture = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name)

const WORDS = new Set('txt log csv tsv json jsonc yaml yml xml toml ini cfg js mjs cjs jsx ts tsx css scss less py rb php java kt c h cpp hpp cs go rs swift sh ps1 bat sql r lua dart vue svelte gradle properties gitignore env'.split(' '))

/** How the phone shows a file: a picture, a web page, Markdown, plain words (code too), or not itself (`other`: another app may). */
export function viewKind(name: string): 'picture' | 'page' | 'markdown' | 'text' | 'other' {
  if (isPicture(name)) return 'picture'
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  if (ext === 'html' || ext === 'htm') return 'page'
  if (ext === 'md' || ext === 'markdown') return 'markdown'
  return WORDS.has(ext) ? 'text' : 'other'
}

/** Whether a tap opens it: shown here, or handed to another app of the phone. */
const opens = (name: string) => viewKind(name) !== 'other' || (isNative && canOpenFile(name))

const PART_TIMEOUT_MS = 30_000
const transient = (err: unknown) => err instanceof Error && (err.message.startsWith('Can’t reach') || err.message.includes('did not answer') || err.message === 'timeout')

const withTimeout = <T,>(work: Promise<T>, ms: number) =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms)
    work.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    )
  })

function bytesOf(base64: string): Uint8Array {
  const raw = atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** Pictures fetched already, so reopening one is instant. A few only: each is held in the phone's memory. */
const kept = new Map<string, Blob>()
const KEPT_MAX = 6

/**
 * A file of a chat, part by part. `progress` is called with 0 to 1 as parts arrive. `keep` holds it for the next time (a picture), and one over `max`
 * bytes is refused. A part that is not answered is asked for again
 * (twice); a file that changes on the computer between parts is refused rather than joined into something that never existed.
 */
export async function fetchChatFile(sessionId: string, path: string, size: number, progress: (done: number) => void, signal: AbortSignal, how: { keep?: boolean; max?: number } = {}): Promise<Blob> {
  const key = `${sessionId}|${path}|${size}`
  const had = how.keep ? kept.get(key) : undefined
  if (had) return had
  const link = useApp.getState().link
  if (!link) throw new Error('Not connected to the computer.')
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let first: PhoneFilePart | null = null
  for (let n = 0; ; n++) {
    let part: PhoneFilePart | null = null
    for (let attempt = 0; part === null; attempt++) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      try {
        part = await withTimeout(link.call<PhoneFilePart>('phone.file', sessionId, path, n), PART_TIMEOUT_MS)
      } catch (err) {
        if (attempt >= 2 || !transient(err)) throw err instanceof Error && err.message === 'timeout' ? new Error('The computer did not answer. Try again.') : err
      }
    }
    if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    if (first && part.size !== first.size) throw new Error('The file changed on the computer. Try again.')
    first ??= part
    if (how.max !== undefined && part.size > how.max) throw new Error('That file is too large.')
    chunks.push(bytesOf(part.data) as Uint8Array<ArrayBuffer>)
    progress((n + 1) / part.parts)
    if (n + 1 >= part.parts) break
  }
  const blob = new Blob(chunks, { type: first.mime })
  if (!how.keep) return blob
  kept.set(key, blob)
  while (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string)
  return blob
}

/** The files the assistant made while answering, under the answer. A tap opens one. */
export function FileCards({ sessionId, files, more }: { sessionId: string; files: ProducedFile[]; more: number }) {
  const setViewing = useApp((s) => s.setViewing)
  return (
    <div className="filecards">
      {files.map((f) => {
        const name = nameOf(f.path)
        const Icon = ICON[fileKind(name)]
        const tap = opens(name)
        const body = (
          <>
            <Icon size={17} />
            <div className="grow">
              <div className="l">{name}</div>
              <div className="d">
                {formatBytes(f.size)}
                {f.status === 'added' ? ' · new' : ' · changed'}
                {!tap && ' · on the computer'}
              </div>
            </div>
            {tap && <ChevronRight size={16} />}
          </>
        )
        return tap ? (
          <button key={f.path} className="m-tool tap" onClick={() => setViewing({ sessionId, file: f })}>
            {body}
          </button>
        ) : (
          <div key={f.path} className="m-tool">
            {body}
          </div>
        )
      })}
      {more > 0 && <div className="notice">and {more} more on the computer</div>}
    </div>
  )
}

const MAX_ZOOM = 8
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function MarkdownImage({ src, alt = '', title }: ComponentProps<'img'>) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const [bar, setBar] = useState(true)
  if (!src || typeof src !== 'string') return <>{alt}</>
  return (
    <>
      <button
        type="button"
        className="image-preview"
        aria-label={alt ? `View full screen: ${alt}` : 'View image full screen'}
        onClick={(e) => {
          e.preventDefault()
          setBar(true)
          setOpen(true)
        }}
      >
        <img src={src} alt={alt} title={title} />
      </button>
      {open && createPortal(
        <dialog
          className="viewer"
          aria-label={alt || 'Image'}
          ref={(el) => {
            dialog.current = el
            if (el && !el.open) el.showModal()
          }}
          onClose={() => setOpen(false)}
        >
          <ZoomImage src={src} alt={alt} onTap={() => setBar((b) => !b)} />
          <div className={`viewer-bar${bar ? '' : ' hide'}`}>
            <div className="grow l">{alt}</div>
            <button className="iconbtn" aria-label="Close image" onClick={() => dialog.current?.close()}>
              <X size={22} />
            </button>
          </div>
        </dialog>,
        document.body
      )}
    </>
  )
}

/** An image that zooms with two fingers, drags when zoomed, and zooms in and out on a double tap. One tap is `onTap`. */
export function ZoomImage({ src, alt, onTap }: { src: string; alt: string; onTap: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  // Scale and offset from the middle of the box; kept out of React state so a gesture never waits for a render.
  const tf = useRef({ s: 1, x: 0, y: 0 })
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{ dist: number; s: number; x: number; y: number; mx: number; my: number } | null>(null)
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const tap = useRef<{ at: number; x: number; y: number; moved: boolean; last: { at: number; x: number; y: number } | null }>({ at: 0, x: 0, y: 0, moved: false, last: null })

  const apply = () => {
    const el = img.current
    const b = box.current
    if (!el || !b) return
    const t = tf.current
    const maxX = Math.max(0, (el.offsetWidth * t.s - b.clientWidth) / 2)
    const maxY = Math.max(0, (el.offsetHeight * t.s - b.clientHeight) / 2)
    t.x = clamp(t.x, -maxX, maxX)
    t.y = clamp(t.y, -maxY, maxY)
    el.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.s})`
  }

  // Relative to the middle of the box.
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect()
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 }
  }

  const zoomAt = (p: { x: number; y: number }, to: number) => {
    const t = tf.current
    const s = clamp(to, 1, MAX_ZOOM)
    t.x = p.x - ((p.x - t.x) / t.s) * s
    t.y = p.y - ((p.y - t.y) / t.s) * s
    t.s = s
    if (s === 1) (t.x = 0), (t.y = 0)
  }

  const onDown = (e: React.PointerEvent) => {
    box.current?.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, local(e))
    const t = tf.current
    if (pointers.current.size === 1) {
      const p = local(e)
      drag.current = { x: p.x, y: p.y, ox: t.x, oy: t.y }
      tap.current = { ...tap.current, at: Date.now(), x: p.x, y: p.y, moved: false }
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
      gesture.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: t.s, x: t.x, y: t.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
      tap.current.moved = true
    }
  }

  const onMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    const t = tf.current
    if (pointers.current.size >= 2 && gesture.current) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
      const g = gesture.current
      const s = clamp((g.s * Math.hypot(a.x - b.x, a.y - b.y)) / g.dist, 1, MAX_ZOOM)
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      // The point of the picture that was under the fingers' middle stays under it.
      t.x = mx - ((g.mx - g.x) / g.s) * s
      t.y = my - ((g.my - g.y) / g.s) * s
      t.s = s
      apply()
    } else if (drag.current) {
      if (Math.hypot(p.x - drag.current.x, p.y - drag.current.y) > 8) tap.current.moved = true
      if (t.s > 1) {
        t.x = drag.current.ox + (p.x - drag.current.x)
        t.y = drag.current.oy + (p.y - drag.current.y)
        apply()
      }
    }
  }

  const onUp = (e: React.PointerEvent) => {
    const had = pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) gesture.current = null
    if (pointers.current.size === 1) {
      // One finger stays after a pinch: carry on dragging from where it is.
      const [rest] = [...pointers.current.values()] as [{ x: number; y: number }]
      drag.current = { x: rest.x, y: rest.y, ox: tf.current.x, oy: tf.current.y }
      return
    }
    if (pointers.current.size > 0 || !had) return
    drag.current = null
    const k = tap.current
    if (k.moved || Date.now() - k.at > 350) return
    const now = Date.now()
    if (k.last && now - k.last.at < 300 && Math.hypot(k.x - k.last.x, k.y - k.last.y) < 40) {
      // Double tap: in to where it was tapped, or back out.
      zoomAt({ x: k.x, y: k.y }, tf.current.s > 1.05 ? 1 : 2.5)
      apply()
      k.last = null
    } else {
      k.last = { at: now, x: k.x, y: k.y }
      // A single tap waits a moment to see whether a second one follows.
      const mark = k.last
      setTimeout(() => k.last === mark && (onTap(), (k.last = null)), 300)
    }
  }

  return (
    <div ref={box} className="zoombox" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <img ref={img} src={src} alt={alt} draggable={false} onLoad={apply} />
    </div>
  )
}
