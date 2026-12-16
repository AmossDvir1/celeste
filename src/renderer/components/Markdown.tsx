import { createContext, memo, useContext, useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy, ImageIcon, X } from 'lucide-react'
import { openLink } from '@/lib/links'
import { splitMarkdown } from '@/lib/markdown-chunks'
import { OpenFence, Visual } from '@/features/visuals/Visual'
import { openFenceBody, visualKind } from '@/features/visuals/spec'

function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="group/code my-3 overflow-hidden rounded-xl border border-edge bg-field">
      <div className="flex h-8 items-center justify-between border-b border-edge/70 px-3 text-[11px] text-ink-faint">
        <span className="font-mono uppercase">{lang ?? 'text'}</span>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-ink-muted hover:bg-hover hover:text-ink"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-[1.6] text-ink">{code}</pre>
    </div>
  )
}

const ImageSites = createContext<{ sites: Set<string>; allow: (origin: string) => void } | null>(null)

function ReplyImage({ src, alt, title }: { src: string; alt: string; title?: string }) {
  const sites = useContext(ImageSites)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const url = URL.parse(src)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return <>{alt || 'Image unavailable'}</>
  if (!sites?.sites.has(url.origin) || failed) {
    return (
      <button
        type="button"
        className="inline-flex max-w-full items-center gap-2 rounded-lg border border-edge px-3 py-2 text-sm text-ink-muted hover:bg-hover"
        title={src}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          sites?.allow(url.origin)
          setFailed(false)
        }}
      >
        <ImageIcon size={16} className="shrink-0" />
        <span className="wrap-anywhere">{failed ? 'Image unavailable. Retry' : 'Show images'} from {url.host}{alt && ` · ${alt}`}</span>
      </button>
    )
  }
  return (
    <>
      <button
        type="button"
        className="max-w-full cursor-zoom-in align-middle"
        aria-label={alt ? `Enlarge image: ${alt}` : 'Enlarge image'}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setOpen(true)
        }}
      >
        <img src={src} referrerPolicy="no-referrer" loading="lazy" decoding="async" alt={alt} title={title}
          className="max-h-[min(40vh,320px)] max-w-full rounded-xl object-contain" onError={() => setFailed(true)} />
      </button>
      {open && createPortal(
        <dialog
          ref={(el) => { if (el && !el.open) el.showModal() }}
          aria-label={alt || 'Image'}
          className="m-auto flex h-full max-h-none w-full max-w-none cursor-zoom-out items-center justify-center bg-black/90 p-5"
          onClick={(e) => { e.stopPropagation(); e.currentTarget.close() }}
          onClose={() => setOpen(false)}
        >
          <img src={src} referrerPolicy="no-referrer" alt={alt} className="max-h-full max-w-full object-contain" />
          <button type="button" aria-label="Close image" className="absolute top-4 right-4 rounded-full bg-black/70 p-2 text-white"><X /></button>
        </dialog>,
        document.body
      )}
    </>
  )
}

const components: Components = {
  img: ({ src, alt, title }) => typeof src === 'string' ? <ReplyImage key={src} src={src} alt={alt ?? ''} title={title} /> : <>{alt}</>,
  h1: ({ children }) => <h1 className="mt-5 mb-2 text-xl font-semibold text-ink first:mt-0">{children}</h1>,
  h2: ({ children }) => <h2 className="mt-5 mb-2 text-[17px] font-semibold text-ink first:mt-0">{children}</h2>,
  h3: ({ children }) => <h3 className="mt-4 mb-1.5 text-[15px] font-semibold text-ink first:mt-0">{children}</h3>,
  p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2.5 list-disc space-y-1 pl-5 marker:text-ink-faint">{children}</ul>,
  ol: ({ children }) => <ol className="my-2.5 list-decimal space-y-1 pl-5 marker:text-ink-faint">{children}</ol>,
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      // A web link opens in Celeste's browser or the person's own, as they chose; Ctrl-click always means their own.
      onClick={(e) => {
        if (!href || !/^https?:\/\//i.test(href)) return
        e.preventDefault()
        void openLink(href, e)
      }}
      className="text-accent-text underline decoration-accent-text/40 underline-offset-2 hover:decoration-accent-text">
      {children}
    </a>
  ),
  blockquote: ({ children }) => <blockquote className="my-3 border-l-2 border-accent-edge pl-4 text-ink-muted">{children}</blockquote>,
  hr: () => <hr className="my-5 border-edge" />,
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded-xl border border-edge">
      <table className="w-full border-collapse text-[13.5px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-raised/70 text-left text-ink-muted">{children}</thead>,
  th: ({ children }) => <th className="border-b border-edge px-3 py-2 font-medium">{children}</th>,
  td: ({ children }) => <td className="border-b border-edge/60 px-3 py-2 align-top last:border-b-0">{children}</td>,
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const lang = /language-(\w+)/.exec(className ?? '')?.[1]
    const text = String(children).replace(/\n$/, '')
    if (!lang && !text.includes('\n')) {
      return <code className="rounded-md bg-raised px-1.5 py-0.5 font-mono text-[0.88em] text-ink">{children as ReactNode}</code>
    }
    // A diagram, a chart or a list of steps is drawn; any other block is code.
    const kind = visualKind(lang)
    if (kind) return <Visual kind={kind} source={text} />
    return <CodeBlock code={text} lang={lang} />
  }
}

/** One piece of a long reply. It is drawn again only when its own text changes, which for all but the last piece is never. */
const Piece = memo(function Piece({ text, first }: { text: string; first: boolean }) {
  // Inside a piece the first and last blocks have no outer margin; the gap between pieces is made here, as between any two blocks.
  const open = useMemo(() => openFenceBody(text), [text])
  return (
    <div className={first ? undefined : /^ {0,3}#{1,3}\s/.test(text) ? 'mt-5' : 'mt-2.5'}>
      <OpenFence.Provider value={open}>
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
          {text}
        </ReactMarkdown>
      </OpenFence.Provider>
    </div>
  )
})

export const Markdown = memo(function Markdown({ children }: { children: string }) {
  const pieces = useMemo(() => splitMarkdown(children), [children])
  const [sites, setSites] = useState(() => new Set<string>())
  const images = useMemo(() => ({ sites, allow: (origin: string) => setSites((prev) => new Set(prev).add(origin)) }), [sites])
  return (
    <ImageSites.Provider value={images}>
      <div className="selectable text-[15px] leading-[1.7] text-ink">
        {pieces.map((p, i) => (
          <Piece key={i} text={p} first={i === 0} />
        ))}
      </div>
    </ImageSites.Provider>
  )
})
