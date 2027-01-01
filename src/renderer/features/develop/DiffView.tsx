import { createContext, useContext, useState } from 'react'
import { ChevronRight, Eye, FilePlus, FileText, FileX } from 'lucide-react'
import type { FileDiff } from '@shared/agent'
import { cn } from '@/lib/cn'
import { basename } from '@/lib/format'
import { openFileInPane } from '@/lib/links'
import { IconButton } from '@/components/ui'
import { MdIcon, isMarkdownName } from '@/components/MdIcon'

/** The folder a session works in, so a changed file's path can be opened. Provided by the chat timeline. */
export const DiffCwdContext = createContext<string | undefined>(undefined)

function FileIcon({ status, path }: { status: FileDiff['status']; path: string }) {
  const cls = 'h-4 w-4 shrink-0'
  if (status === 'added') return isMarkdownName(path) ? <MdIcon className={cn(cls, 'text-success')} /> : <FilePlus className={cn(cls, 'text-success')} />
  if (status === 'deleted') return isMarkdownName(path) ? <MdIcon className={cn(cls, 'text-danger')} /> : <FileX className={cn(cls, 'text-danger')} />
  if (isMarkdownName(path)) return <MdIcon className={cn(cls, 'text-ink-muted')} />
  return <FileText className={cn(cls, 'text-ink-muted')} />
}

/** The lines of one file's change. A file that has none to show says why. */
export function DiffLines({ diff, className }: { diff: FileDiff; className?: string }) {
  if (diff.binary || diff.truncated || diff.hunks.length === 0) {
    const why = diff.binary ? 'This file is not text, so there are no lines to show.' : diff.truncated ? 'This change is too large to show here.' : diff.status === 'added' ? 'An empty file.' : 'No lines changed (the file’s settings may have).'
    return <div className={cn('px-4 py-3 text-sm text-ink-muted', className)}>{why}</div>
  }
  return (
    <div className={cn('selectable overflow-x-auto font-mono text-sm leading-[1.65]', className)}>
      {diff.hunks.map((h, n) => (
        <div key={`${n}-${h.header}`}>
          <div className="bg-raised/60 px-3 py-1 text-ink-faint">{h.header}</div>
          {h.lines.map((l, i) => (
            <div key={i} className={cn('grid min-w-max grid-cols-[40px_40px_1fr]', l.type === 'add' && 'bg-success/10', l.type === 'del' && 'bg-danger/10')}>
              <span className="pr-2 text-right text-ink-faint/70 select-none">{l.oldNo ?? ''}</span>
              <span className="pr-2 text-right text-ink-faint/70 select-none">{l.newNo ?? ''}</span>
              <span className={cn('pr-4 whitespace-pre', l.type === 'add' && 'text-success', l.type === 'del' && 'text-danger', l.type === 'ctx' && 'text-ink-muted')}>
                <span className="inline-block w-4 text-center select-none">{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
                {l.text}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

export function DiffFile({ diff, defaultOpen = true, actions, inCard = false }: { diff: FileDiff; defaultOpen?: boolean; /** Buttons at the end of the file's title bar. */ actions?: React.ReactNode; /** Inside a card, which already draws the edge. */ inCard?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  const cwd = useContext(DiffCwdContext)
  const dir = diff.path.slice(0, diff.path.length - basename(diff.path).length)
  // A Markdown file that still exists opens in the viewer, as in the Files panel.
  const canOpen = !!cwd && diff.status !== 'deleted' && isMarkdownName(diff.path)
  const openIt = () => void openFileInPane(`${cwd}${cwd?.includes('\\') ? '\\' : '/'}${diff.path}`)
  return (
    <div className={cn('overflow-hidden bg-field', !inCard && 'rounded-xl border border-edge')}>
      <div className="flex items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-10 min-w-0 flex-1 items-center gap-2.5 px-3 text-left hover:bg-hover"
      >
        <ChevronRight className={cn('h-4 w-4 shrink-0 text-ink-faint transition-transform', open && 'rotate-90')} />
        <FileIcon status={diff.status} path={diff.path} />
        <span className="min-w-0 flex-1 truncate font-mono text-sm">
          <span className="text-ink-faint">{dir}</span>
          <span className="text-ink">{basename(diff.path)}</span>
        </span>
        {diff.status === 'added' && <span className="rounded bg-success/15 px-1.5 text-xs text-success">new</span>}
        <span className="shrink-0 font-mono text-xs">
          <span className="text-success">+{diff.added}</span> <span className="text-danger">−{diff.removed}</span>
        </span>
      </button>
      {(canOpen || actions) && (
        <div className="flex shrink-0 items-center gap-1 pr-2">
          {canOpen && (
            <IconButton label="View" size="sm" onClick={openIt}>
              <Eye className="h-4 w-4" />
            </IconButton>
          )}
          {actions}
        </div>
      )}
      </div>
      {open && <DiffLines diff={diff} className="border-t border-edge/70" />}
    </div>
  )
}

export function DiffList({ diffs, defaultOpen = true, inCard = false }: { diffs: FileDiff[]; defaultOpen?: boolean; inCard?: boolean }) {
  return (
    <div className={inCard ? 'divide-y divide-edge/70' : 'space-y-2'}>
      {diffs.map((d) => (
        <DiffFile key={d.path} diff={d} defaultOpen={defaultOpen} inCard={inCard} />
      ))}
    </div>
  )
}
