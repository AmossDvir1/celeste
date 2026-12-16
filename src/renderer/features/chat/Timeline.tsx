import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  FilePen,
  FilePlus,
  FileText,
  Globe,
  Plug,
  RotateCcw,
  Search,
  ShieldQuestion,
  SquareTerminal,
  Wrench,
  X
} from 'lucide-react'
import type { AskAnswers, ToolKind } from '@shared/agent'
import { moonName, otherSeat, PATTERNS, withoutBlock, type MoonPattern, type MoonRole } from '@shared/moons'
import { core } from '@/api'
import { cn } from '@/lib/cn'
import { formatDuration } from '@/lib/format'
import { Markdown } from '@/components/Markdown'
import { ShimmerText } from '@/components/ShimmerText'
import { Button, Spinner } from '@/components/ui'
import { DiffCwdContext, DiffList } from '@/features/develop/DiffView'
import { RevertDialog } from '@/features/develop/RevertDialog'
import { ReviewDialog } from '@/features/develop/ReviewDialog'
import { MoonMark } from '@/features/moons/MoonMark'
import { MoonsCompareCard, MoonsEndedLine, MoonsHandLine, MoonsPlanCard, MoonsTalk } from '@/features/moons/MoonsCards'
import { useSessions } from '@/stores/sessions'
import { lookupModel, useModels } from '@/stores/models'
import { AttachmentStrip } from './attachments'
import { AskUserCard } from './AskUserCard'
import { describeDuration } from '@shared/desktop'
import { ContextStrip } from './context'
import { ProposalCard } from './ProposalCard'
import { DesktopCard } from './DesktopCard'
import { FileCards } from './FileCards'
import { WorkflowRunCard } from './WorkflowRunCard'
import { HelperCard } from './HelperCard'
import type { Session, TimelineItem } from '@/stores/types'

import { toBlocks, summarize, type Block, type ThinkingItem, type ToolItem } from './blocks'

export { toBlocks }

const TOOL_ICON: Record<ToolKind, typeof Wrench> = {
  read: FileText,
  edit: FilePen,
  write: FilePlus,
  shell: SquareTerminal,
  web: Globe,
  search: Search,
  mcp: Plug,
  agent: Bot,
  other: Wrench
}

/* ---------- user and assistant messages ---------- */

const UserMessage = memo(function UserMessage({
  item,
  canRevert,
  onRevert,
  onReview,
  parentTitle
}: {
  item: Extract<TimelineItem, { kind: 'user' }>
  canRevert: boolean
  onRevert: (checkpointId: string) => void
  onReview: (checkpointId: string) => void
  /** In a helper: the chat that started it, for the label on what that chat's assistant wrote. */
  parentTitle?: string
}) {
  const checkpoint = item.checkpoint
  const files = checkpoint?.files
  const added = files?.reduce((n, f) => n + f.added, 0) ?? 0
  const removed = files?.reduce((n, f) => n + f.removed, 0) ?? 0
  // The task or a follow-up that the assistant of the parent chat wrote: not the person's words, so it is not drawn as theirs.
  if (item.from === 'parent') {
    return (
      <div className="animate-fade-up flex flex-col items-start gap-1">
        <div className="text-xs text-ink-faint">From {parentTitle ?? 'the assistant that started this helper'}</div>
        <div className="selectable max-w-[78%] rounded-2xl rounded-bl-md border border-accent-edge/60 bg-accent-soft/40 px-4 py-2.5 text-[15px] leading-[1.6] whitespace-pre-wrap text-ink">{item.text}</div>
      </div>
    )
  }
  return (
    <div className="animate-fade-up flex flex-col items-end gap-2">
      {item.context && <ContextStrip items={item.context} className="max-w-[78%] justify-end" />}
      {item.attachments.length > 0 && <AttachmentStrip items={item.attachments} className="max-w-[78%] justify-end" />}
      {item.text && (
        <div className="selectable max-w-[78%] rounded-2xl rounded-br-md border border-edge bg-raised px-4 py-2.5 text-[15px] leading-[1.6] whitespace-pre-wrap text-ink">
          {item.text}
        </div>
      )}
      {checkpoint && (
        <div className="flex items-center gap-2 text-xs text-ink-faint">
          {files && files.length === 0 && <span>No files changed</span>}
          {files && files.length > 0 && (
            <button
              type="button"
              onClick={() => onReview(checkpoint.id)}
              className="rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink"
            >
              {files.length}
              {checkpoint.more ? `+${checkpoint.more}` : ''} {files.length === 1 && !checkpoint.more ? 'file' : 'files'} changed{' '}
              <span className="font-mono">
                <span className="text-success">+{added}</span> <span className="text-danger">−{removed}</span>
              </span>
              {/* The name starts with the words on the button, then says what pressing it does. */}
              <span className="sr-only">. Review the changes this message made</span>
            </button>
          )}
          <button
            type="button"
            disabled={!canRevert}
            onClick={() => onRevert(checkpoint.id)}
            aria-label="Revert to before this message"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" /> Revert to before this
          </button>
        </div>
      )}
    </div>
  )
})

/** The top of a helper: whose helper it is, with a way back. */
function HelperBanner({ parentId, parentTitle, develop, moonName: moon }: { parentId: string; parentTitle: string; develop: boolean; /** The child of a Two Moons chat: its name there. */ moonName?: string }) {
  const open = useSessions((s) => s.open)
  const exists = useSessions((s) => s.sessions[parentId] !== undefined)
  return (
    <div role="note" aria-label={moon ? moon : 'Helper'} className="rounded-xl border border-edge bg-field/50 px-3.5 py-2.5 text-[13px] text-ink-muted">
      {moon ? `The ${moon} in` : 'Helper started by the assistant in'}{' '}
      {exists ? (
        <button type="button" onClick={() => open(parentId)} className="font-medium text-ink underline decoration-edge-strong underline-offset-2 hover:text-accent-text">
          {parentTitle}
        </button>
      ) : (
        <span className="font-medium text-ink">{parentTitle}</span>
      )}
      {moon ? '. Celeste gives it its turns.' : '. Its last answer goes back there.'}
      {develop && !moon && <span className="block text-ink-faint">Changes are saved with {parentTitle}’s checkpoints.</span>}
    </div>
  )
}

const RevertedNotice = memo(function RevertedNotice({ item, canUndo, onUndo }: { item: Extract<TimelineItem, { kind: 'reverted' }>; canUndo: boolean; onUndo: () => void }) {
  const parts = [item.restored > 0 && `${item.restored} ${item.restored === 1 ? 'file' : 'files'} put back`, item.removed > 0 && `${item.removed} removed`].filter(Boolean)
  return (
    <div className="flex items-center justify-center gap-2 text-xs text-ink-faint">
      <RotateCcw className="h-3 w-3" />
      <span>{parts.length ? `Reverted: ${parts.join(', ')}.` : 'Reverted: nothing needed to change.'}</span>
      {canUndo && (
        <button type="button" onClick={onUndo} className="rounded-md px-1.5 py-0.5 underline decoration-edge-strong underline-offset-2 hover:bg-hover hover:text-ink">
          Undo
        </button>
      )}
    </div>
  )
})

/** A command the agent started and did not wait for: one line that follows it to its end, with its output one click away. */
const BackgroundNotice = memo(function BackgroundNotice({ item, sessionId, onStop }: { item: Extract<TimelineItem, { kind: 'background' }>; sessionId: string; onStop: (taskId: string) => void }) {
  const running = item.status === 'running'
  const [showing, setShowing] = useState(false)
  const [output, setOutput] = useState<{ text: string; truncated: boolean } | { error: string } | null>(null)
  const box = useRef<HTMLPreElement>(null)

  // What it has written so far, looked at again every couple of seconds while it runs and the output is open, and once more when it ends.
  useEffect(() => {
    if (!showing || !item.outputFile) return
    let alive = true
    const look = () =>
      void core.call('sessions.backgroundOutput', sessionId, item.taskId).then(
        (r) => alive && setOutput(r),
        (err: unknown) => alive && setOutput({ error: err instanceof Error ? err.message : 'The output could not be read.' })
      )
    look()
    const timer = running ? setInterval(look, 2000) : undefined
    return () => {
      alive = false
      if (timer) clearInterval(timer)
    }
  }, [showing, running, item.outputFile, item.taskId, sessionId])

  // Follow the end of the output, as a terminal does.
  useLayoutEffect(() => {
    const el = box.current
    if (el) el.scrollTop = el.scrollHeight
  }, [output])

  return (
    <div className="max-w-[760px] overflow-hidden rounded-xl border border-edge bg-panel/60 text-[13.5px]">
      <div className="flex items-center gap-2 px-3 py-2" title={item.command}>
        <SquareTerminal className="h-4 w-4 shrink-0 text-ink-muted" />
        <span className="min-w-0 flex-1 truncate text-ink">{running ? `Running in the background: ${item.title}` : item.status === 'stopped' ? `Stopped: ${item.title}` : item.summary || item.title}</span>
        {item.endedAt ? <span className="shrink-0 text-xs text-ink-faint">{formatDuration(item.endedAt - item.startedAt)}</span> : null}
        {item.outputFile && (
          <button type="button" aria-expanded={showing} onClick={() => setShowing(!showing)} className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-muted hover:bg-hover hover:text-ink">
            {showing ? 'Hide output' : 'Show output'}
          </button>
        )}
        {running && (
          <button type="button" aria-label="Stop this command" onClick={() => onStop(item.taskId)} className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-ink-muted hover:bg-hover hover:text-ink">
            Stop
          </button>
        )}
        {running ? <Spinner className="h-3.5 w-3.5" /> : item.status === 'completed' ? <Check className="h-3.5 w-3.5 text-success" /> : <X className="h-3.5 w-3.5 text-danger" />}
      </div>
      {showing && (
        <pre ref={box} aria-label="Output" className="selectable max-h-[260px] overflow-auto border-t border-edge/70 bg-field p-3 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap text-ink-muted">
          {output === null ? 'Reading…' : 'error' in output ? output.error : `${output.truncated ? '[only the end is shown]\n' : ''}${output.text.trimEnd() || '(nothing written yet)'}`}
        </pre>
      )}
    </div>
  )
})

/** In a Two Moons chat: who wrote an assistant message. */
interface MoonAuthor {
  name: string
  role: MoonRole
  second: boolean
  model: string
}

const AssistantMessage = memo(function AssistantMessage({ item, author }: { item: Extract<TimelineItem, { kind: 'assistant' }>; author?: MoonAuthor }) {
  // The moons' answers end with a block that only Celeste reads: it is never shown, also while it is still arriving.
  const text = author ? withoutBlock(item.text) : item.text
  if (author && !text.trim()) return null
  return (
    <div className="animate-fade-up max-w-[760px]">
      {author && (
        <div className="mb-1 flex items-center gap-1.5 text-[13px] text-ink-soft">
          <MoonMark role={author.role} second={author.second} size={24} />
          <span className="font-medium">{author.name}</span>
          <span className="text-ink-faint">{author.model}</span>
        </div>
      )}
      <Markdown>{text}</Markdown>
    </div>
  )
})

/** Whether an assistant message has nothing left to show once the moons' block is taken away. Asked again only for a message that changed. */
const emptyAfterBlock = new WeakMap<object, boolean>()
function drawsNothing(item: Extract<TimelineItem, { kind: 'assistant' }>): boolean {
  let known = emptyAfterBlock.get(item)
  if (known === undefined) {
    known = withoutBlock(item.text).trim() === ''
    emptyAfterBlock.set(item, known)
  }
  return known
}

/* ---------- thinking ---------- */

/** What the assistant thought. Chat folds it into a group; Develop shows it, a little at a time: the last lines while it streams, a line when done. */
const ThinkingRow = memo(function ThinkingRow({ item }: { item: ThinkingItem }) {
  const [open, setOpen] = useState(false)
  const done = item.endedAt !== undefined
  const body = 'mt-1 ml-1 border-l-2 border-edge-strong pl-4 text-[13.5px] leading-[1.65] text-ink-muted italic'
  if (!done) {
    // While it streams only the last lines show, and a click opens all of it. (A long line of thought is a lot to draw for each word.)
    const tail = item.text.length > TAIL ? `…${item.text.slice(-TAIL).trimStart()}` : item.text
    return (
      <div className="max-w-[760px]">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex items-center gap-1.5 rounded-md py-0.5 text-[13px] text-ink-muted hover:text-ink">
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
          <ShimmerText active>Thinking</ShimmerText>
        </button>
        <div className={cn(body, !open && 'max-h-[5.2em] overflow-hidden')}>{open ? item.text : tail}</div>
      </div>
    )
  }
  return (
    <div className="max-w-[760px]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-md py-0.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
        Thought for {formatDuration((item.endedAt ?? item.startedAt) - item.startedAt)}
      </button>
      {open && <div className={body}>{item.text}</div>}
    </div>
  )
})

/** About three lines of thinking, as shown while it streams in Develop. */
const TAIL = 240

/* ---------- tools ---------- */

function StatusMark({ status }: { status: ToolItem['status'] }) {
  if (status === 'running') return <Spinner className="h-3.5 w-3.5" />
  if (status === 'ok') return <Check className="h-3.5 w-3.5 text-success" />
  return <X className="h-3.5 w-3.5 text-danger" />
}

const ToolCard = memo(function ToolCard({ item, detailed }: { item: ToolItem; detailed: boolean }) {
  const Icon = TOOL_ICON[item.tool]
  const hasBody = item.output.trim().length > 0 || (item.diff?.length ?? 0) > 0
  // Develop shows diffs and running commands open. Chat keeps everything folded.
  const [open, setOpen] = useState(detailed && ((item.diff?.length ?? 0) > 0 || item.status === 'running'))
  const duration = item.endedAt ? formatDuration(item.endedAt - item.startedAt) : null
  // Only what is on screen is worked out: a closed card has no use for its output split into lines.
  const outputLines = open ? item.output.trimEnd().split('\n') : []

  return (
    <div className={cn('max-w-[760px] overflow-hidden rounded-xl border bg-panel/60', item.status === 'failed' ? 'border-danger/40' : 'border-edge')}>
      <button
        type="button"
        disabled={!hasBody}
        aria-expanded={hasBody ? open : undefined}
        onClick={() => setOpen(!open)}
        className={cn('flex w-full items-center gap-2.5 px-3 py-2 text-left', hasBody && 'hover:bg-hover')}
      >
        <Icon className="h-4 w-4 shrink-0 text-ink-muted" />
        <span className={cn('min-w-0 flex-1 truncate text-[13.5px]', item.tool === 'shell' && 'font-mono text-[12.5px]')}>{item.title}</span>
        {duration && <span className="shrink-0 text-xs text-ink-faint">{duration}</span>}
        <StatusMark status={item.status} />
        {hasBody && <ChevronRight className={cn('h-4 w-4 shrink-0 text-ink-faint transition-transform', open && 'rotate-90')} />}
      </button>
      {open && hasBody && (
        <div className="space-y-2 border-t border-edge/70 p-3">
          {item.diff && item.diff.length > 0 && <DiffList diffs={item.diff} />}
          {item.output.trim() && (
            <pre className="selectable max-h-[260px] overflow-auto rounded-lg bg-field p-3 font-mono text-[12.5px] leading-[1.6] whitespace-pre-wrap text-ink-muted">
              {item.status === 'running' && outputLines.length > 8 ? outputLines.slice(-8).join('\n') : item.output.trimEnd()}
            </pre>
          )}
        </div>
      )}
    </div>
  )
})

const sameItems = (a: readonly unknown[], b: readonly unknown[]) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * A run of thinking and tool calls folded into one line, closed until the person opens it (also while it is still going: what it
 * is doing now is the line under the conversation). Chat folds all of it; Develop folds the quiet part, reading and searching.
 */
const ActivityGroup = memo(
  function ActivityGroup({ items, detailed }: { items: (ToolItem | ThinkingItem)[]; detailed: boolean }) {
    const tools = items.filter((i): i is ToolItem => i.kind === 'tool')
    const running = tools.some((t) => t.status === 'running') || items.some((i) => i.kind === 'thinking' && i.endedAt === undefined)
    const [open, setOpen] = useState(false)
    const start = Math.min(...items.map((i) => i.startedAt))
    const end = Math.max(...items.map((i) => ('endedAt' in i && i.endedAt ? i.endedAt : start)))
    const label = running ? (tools.length ? 'Working' : 'Thinking') : tools.length ? summarize(tools) : 'Thought'

    return (
      <div className="max-w-[760px]">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex items-center gap-2 rounded-md py-0.5 text-[13px] text-ink-muted hover:text-ink"
        >
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
          {running ? (
            <ShimmerText active>{`${label}…`}</ShimmerText>
          ) : (
            `${label}${tools.length ? ' · ' : ' for '}${formatDuration(end - start)}`
          )}
        </button>
        {open && (
          <div className="mt-1.5 ml-1 space-y-1.5 border-l-2 border-edge pl-4">
            {items.map((i) => (i.kind === 'tool' ? <ToolCard key={i.id} item={i} detailed={detailed} /> : <ThinkingRow key={i.id} item={i} />))}
          </div>
        )}
      </div>
    )
  },
  (a, b) => a.detailed === b.detailed && sameItems(a.items, b.items)
)

/* ---------- approval ---------- */

const APPROVAL_TITLE: Partial<Record<ToolKind, string>> = {
  shell: 'Run this command?',
  edit: 'Edit these files?',
  write: 'Create this file?',
  web: 'Allow web access?',
  mcp: 'Call this tool?',
  agent: 'Start a helper agent?'
}

const describeMinutes = (minutes: number): string => describeDuration(minutes * 60_000)

const ApprovalCard = memo(function ApprovalCard({
  item,
  onAnswer
}: {
  item: Extract<TimelineItem, { kind: 'approval' }>
  onAnswer: (requestId: string, allow: boolean, always?: boolean, minutes?: number) => void
}) {
  const Icon = TOOL_ICON[item.tool]
  const [minutes, setMinutes] = useState(item.slider?.value ?? 0)
  const [untilStopped, setUntilStopped] = useState(false)
  // A command on a device is Celeste's own approval: it names the device, and cannot be allowed for the whole session.
  const onDevice = item.requestId.startsWith('tool-')
  if (item.status !== 'pending') {
    const allowed = item.status === 'allowed'
    return (
      <div className="flex max-w-[760px] items-center gap-2 text-[13px] text-ink-muted">
        {allowed ? <Check className="h-3.5 w-3.5 text-success" /> : <X className="h-3.5 w-3.5 text-danger" />}
        {allowed ? 'You allowed' : 'You denied'}: <span className="truncate font-mono text-[12.5px]">{item.title}</span>
      </div>
    )
  }
  return (
    <div role="group" aria-label="Approval needed" className="animate-fade-up max-w-[760px] rounded-xl border border-accent-edge bg-accent-soft/50 p-4">
      <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
        <ShieldQuestion className="h-[18px] w-[18px] text-accent-text" />
        {onDevice ? (item.title.endsWith('?') ? item.title : `${item.title}?`) : (APPROVAL_TITLE[item.tool] ?? 'Allow this action?')}
      </div>
      <div className="mt-2.5 flex items-start gap-2.5 rounded-lg bg-field px-3 py-2.5">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" />
        <div className="selectable min-w-0 font-mono text-[12.5px] leading-[1.6] break-words whitespace-pre-wrap text-ink">
          {item.detail ?? item.title}
        </div>
      </div>
      {item.slider && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-3">
            <label htmlFor={`minutes-${item.requestId}`} className="w-[120px] shrink-0 text-[13px] text-ink-muted">
              {untilStopped ? 'Until I stop it' : `For ${describeMinutes(minutes)}`}
            </label>
            <input
              id={`minutes-${item.requestId}`}
              type="range"
              aria-label={`How long: ${untilStopped ? 'until I stop it' : describeMinutes(minutes)}`}
              min={item.slider.min}
              max={item.slider.max}
              step={item.slider.step}
              value={minutes}
              disabled={untilStopped}
              onChange={(e) => setMinutes(Number(e.target.value))}
              className="h-1.5 flex-1 cursor-pointer accent-[var(--c-accent)] disabled:opacity-40"
            />
          </div>
          {item.slider.until !== undefined && (
            <label className="flex items-center gap-2 text-[13px] text-ink-muted">
              <input type="checkbox" checked={untilStopped} onChange={(e) => setUntilStopped(e.target.checked)} className="accent-[var(--c-accent)]" />
              Until I stop it
              <span className="text-ink-faint">(ends by itself after 5 minutes with nothing done, or 12 hours)</span>
            </label>
          )}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" onClick={() => onAnswer(item.requestId, true, undefined, item.slider ? (untilStopped && item.slider.until !== undefined ? item.slider.until : minutes) : undefined)} autoFocus>
          {item.choices?.allow ?? 'Allow'}
        </Button>
        {item.choices ? (
          <Button variant="secondary" size="sm" onClick={() => onAnswer(item.requestId, true, true)}>
            {item.choices.always}
          </Button>
        ) : (
          !onDevice && (
            <Button variant="secondary" size="sm" onClick={() => onAnswer(item.requestId, true, true)}>
              Allow for this session
            </Button>
          )
        )}
        <Button variant="ghost" size="sm" onClick={() => onAnswer(item.requestId, false)}>
          Deny
        </Button>
      </div>
    </div>
  )
})

/** A question card, with its answer wired to its own request. */
const AskRow = memo(function AskRow({ item, onAsk }: { item: Extract<TimelineItem, { kind: 'ask' }>; onAsk: (requestId: string, answers: AskAnswers) => void }) {
  return <AskUserCard item={item} onAnswer={(a) => onAsk(item.requestId, a)} />
})

const MemoWorkflowRunCard = memo(WorkflowRunCard)
const MemoDesktopCard = memo(DesktopCard)
const MemoFileCards = memo(FileCards)

/* ---------- errors, notices, activity ---------- */

const ErrorCard = memo(function ErrorCard({ item, onRetry }: { item: Extract<TimelineItem, { kind: 'error' }>; onRetry?: () => void }) {
  return (
    <div role="alert" className="animate-fade-up flex max-w-[760px] items-start gap-3 rounded-xl border border-danger/40 bg-danger/10 p-4">
      <CircleAlert className="mt-0.5 h-[18px] w-[18px] shrink-0 text-danger" />
      <div className="min-w-0 flex-1">
        <div className="text-[14px] font-medium text-ink">Something went wrong</div>
        <div className="mt-0.5 text-[13.5px] text-ink-muted">{item.error.message}</div>
        {item.error.retryable && onRetry && (
          <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </div>
  )
})

export function ActivityLine({ activity }: { activity: NonNullable<Session['activity']> }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-2.5 text-[14px]">
      {activity.working ? (
        <span className="relative flex h-2.5 w-2.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
        </span>
      ) : (
        <span className="h-2.5 w-2.5 rounded-full border-2 border-accent-text" aria-hidden />
      )}
      <ShimmerText active={activity.working}>{activity.label}</ShimmerText>
      {activity.working && <span className="text-ink-faint">…</span>}
    </div>
  )
}

/* ---------- the timeline ---------- */

const blockId = (b: Block) => (b.kind === 'group' ? b.id : b.item.id)
const holds = (b: Block, id: string) => (b.kind === 'group' ? b.items.some((i) => i.id === id) : b.item.id === id)

/** How many blocks a long conversation opens with at the bottom, and how many more each "earlier" brings. */
const FIRST = 30
const PAGE = 20
/** The newest blocks are always drawn in full; older ones are only drawn while they are near the screen. */
const LIVE_TAIL = 12

const NO_ROOT: RefObject<HTMLDivElement | null> = { current: null }

/** The top of what is drawn, when older blocks are held back: it loads more as it comes near the screen. */
function Earlier({ hidden, onMore, root }: { hidden: number; onMore: () => void; root: RefObject<HTMLDivElement | null> }) {
  const ref = useRef<HTMLButtonElement>(null)
  const more = useRef(onMore)
  more.current = onMore
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && more.current(), { root: root.current, rootMargin: '900px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
    // It watches again after each page, in case the next is already near.
  }, [root, hidden])
  return (
    <button ref={ref} type="button" onClick={onMore} className="mx-auto flex rounded-full border border-edge px-3 py-1 text-xs text-ink-muted hover:bg-hover hover:text-ink">
      Show earlier messages ({hidden})
    </button>
  )
}

export function Timeline({
  session,
  following,
  scroller,
  onApproval,
  onAsk,
  onRetry,
  compact = false
}: {
  session: Session
  following: boolean
  /** The element that scrolls, to keep what is being read in place when earlier messages are added above it. */
  scroller?: RefObject<HTMLDivElement | null>
  onApproval: (requestId: string, allow: boolean, always?: boolean, minutes?: number, again?: string) => void
  onAsk: (requestId: string, answers: AskAnswers) => void
  onRetry: () => void
  /** The small side window: everything the assistant did is folded to one line, in Develop too, as in Chat. */
  compact?: boolean
}) {
  // Two Moons: in the chat itself, and in the child's own chat (whose parent names it as its second moon).
  const parentMoons = useSessions((s) => (session.parentId ? s.sessions[session.parentId]?.moons : undefined))
  const moonsPattern: MoonPattern | undefined = session.moons?.pattern ?? (parentMoons?.childId === session.id ? parentMoons.pattern : undefined)
  const moonSeat = session.moons ? PATTERNS[session.moons.pattern].pen : parentMoons && moonsPattern ? otherSeat(parentMoons.pattern) : undefined
  const byId = useModels((s) => s.byId)
  const modelLabel = lookupModel(byId, session.model, session.vendor).label
  const author = useMemo<MoonAuthor | undefined>(() => {
    if (!moonsPattern || moonSeat === undefined) return undefined
    const roles = PATTERNS[moonsPattern].roles
    return { name: moonName(moonsPattern, moonSeat), role: roles[moonSeat], second: moonSeat === 1 && roles[0] === roles[1], model: modelLabel }
  }, [moonsPattern, moonSeat, modelLabel])
  // The conversation blocks of the run that is going on are open; the ones before it are folded.
  // In a full Two Moons chat the run's live talk is drawn in the stage at the bottom, so it is left out of the history here.
  const running = session.moonsTurn != null
  const liveMoons = useMemo(() => {
    const ids = new Set<string>()
    if (!running) return ids
    for (let i = session.items.length - 1; i >= 0; i--) {
      const it = session.items[i]
      if (it.kind === 'user') break
      if (it.kind === 'moonsTalk') ids.add(it.id)
    }
    return ids
  }, [running, session.items])
  const blocks = useMemo(() => {
    const all = toBlocks(session.items, compact ? 'chat' : session.mode)
    // An answer that is only the moons' block draws nothing, and leaves no gap either.
    const shown = moonsPattern ? all.filter((b) => !(b.kind === 'item' && b.item.kind === 'assistant' && drawsNothing(b.item))) : all
    return session.moons && !compact ? shown.filter((b) => !(b.kind === 'item' && b.item.kind === 'moonsTalk' && liveMoons.has(b.item.id))) : shown
  }, [session.items, session.mode, session.moons, compact, moonsPattern, liveMoons])
  const detailed = session.mode === 'develop' && !compact
  const revert = useSessions((s) => s.revert)
  const stopSession = useSessions((s) => s.stopBackground)
  const [target, setTarget] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState<string | null>(null)
  // Only the newest revert can be undone, and only until the person says something else: after that, files have moved on.
  const lastReverted = useMemo(() => {
    const last = session.items.findLast((it) => it.kind === 'user' || it.kind === 'reverted')
    return last?.kind === 'reverted' ? last.id : undefined
  }, [session.items])
  const idle = session.status === 'idle'
  // In a helper: the chat that started it, by its name now (it may have been renamed), else as the helper's log first said it.
  const parentName = useSessions((s) => (session.parentId ? s.sessions[session.parentId]?.title : undefined))
  const parentTitle = parentName ?? (session.items.find((it) => it.kind === 'spawned') as Extract<TimelineItem, { kind: 'spawned' }> | undefined)?.parentTitle

  // The callbacks the cards get never change, so a card is drawn again only when it itself changes.
  const latest = useRef({ onApproval, onAsk, onRetry })
  latest.current = { onApproval, onAsk, onRetry }
  const approve = useCallback((requestId: string, allow: boolean, always?: boolean, minutes?: number, again?: string) => latest.current.onApproval(requestId, allow, always, minutes, again), [])
  const ask = useCallback((requestId: string, answers: AskAnswers) => latest.current.onAsk(requestId, answers), [])
  const retry = useCallback(() => latest.current.onRetry(), [])
  const sessionId = session.id
  const undo = useCallback((undoId: string) => void revert(sessionId, undoId), [revert, sessionId])
  const stopBackground = useCallback((taskId: string) => stopSession(sessionId, taskId), [stopSession, sessionId])

  // A long conversation is drawn from near its end; what is above is held back until the reader goes there. The first block that
  // is drawn is remembered by its id, so what is drawn does not shift as the conversation grows.
  const [from, setFrom] = useState<string | null>(null)
  const tail = Math.max(0, blocks.length - FIRST)
  const start = from === null ? -1 : blocks.findLastIndex((b) => holds(b, from))
  // Only trim on growth or returning to the bottom. A short page may itself trigger Earlier.
  const previous = useRef({ length: blocks.length, following })
  const trim = following && (!previous.current.following || blocks.length > previous.current.length)
  const index = start < 0 || (trim && tail - start >= PAGE) ? tail : start
  const first = blocks[index]
  useLayoutEffect(() => {
    previous.current = { length: blocks.length, following }
    if (first && from !== blockId(first)) setFrom(blockId(first))
  }, [from, first, blocks.length, following])
  const opened = useRef<number | null>(null)
  if (opened.current === null && blocks.length > 0) opened.current = index
  const hold = useRef<{ height: number; top: number } | null>(null)
  const more = useCallback(() => {
    const el = scroller?.current
    hold.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null
    const at = Math.max(0, index - PAGE)
    const b = blocks[at]
    if (b) setFrom(blockId(b))
  }, [blocks, index, scroller])
  // Messages added above keep what the reader is looking at where it was.
  useLayoutEffect(() => {
    const el = scroller?.current
    const h = hold.current
    hold.current = null
    if (el && h) el.scrollTop = h.top + (el.scrollHeight - h.height)
  }, [from, scroller])

  return (
    <DiffCwdContext.Provider value={session.cwd ?? undefined}>
    <div className="space-y-4">
      {target && <RevertDialog sessionId={session.id} checkpointId={target} onClose={() => setTarget(null)} />}
      {reviewing && <ReviewDialog sessionId={session.id} scope={reviewing} onClose={() => setReviewing(null)} />}
      {index > 0 && <Earlier hidden={index} onMore={more} root={scroller ?? NO_ROOT} />}
      {blocks.slice(index).map((b, n) => {
        const at = index + n
        // Blocks far from the end are skipped by the browser while they are off screen (nothing is laid out or painted for them), and
        // those brought in from above do not play the entrance animation.
        const cls = cn(at < blocks.length - LIVE_TAIL && 'cv-auto', at < (opened.current ?? 0) && 'no-anim')
        return (
          <div key={blockId(b)} className={cls || undefined}>
            {renderBlock(b)}
          </div>
        )
      })}
      {session.activity && <ActivityLine activity={session.activity} />}
    </div>
    </DiffCwdContext.Provider>
  )

  function renderBlock(b: Block) {
    if (b.kind === 'group') return <ActivityGroup items={b.items} detailed={detailed} />
    const it = b.item
    switch (it.kind) {
      case 'user':
        return <UserMessage item={it} canRevert={idle && !!it.checkpoint} onRevert={setTarget} onReview={setReviewing} parentTitle={parentTitle} />
      case 'helper':
        return <HelperCard item={it} />
      case 'spawned':
        return <HelperBanner parentId={it.parentId} parentTitle={parentTitle ?? it.parentTitle} develop={session.mode === 'develop' && !session.worktree} moonName={parentMoons?.childId === session.id ? moonName(parentMoons.pattern, otherSeat(parentMoons.pattern)) : undefined} />
      case 'workflow':
        return <MemoWorkflowRunCard runId={it.runId} name={it.name} workflowId={it.workflowId} />
      case 'desktop':
        return <MemoDesktopCard item={it} />
      case 'files':
        return <MemoFileCards sessionId={session.id} files={it.files} more={it.more} />
      case 'background':
        return <BackgroundNotice item={it} sessionId={session.id} onStop={stopBackground} />
      case 'reverted':
        return <RevertedNotice item={it} canUndo={idle && it.id === lastReverted} onUndo={() => undo(it.undoId)} />
      case 'assistant':
        return <AssistantMessage item={it} author={author} />
      case 'thinking':
        return <ThinkingRow item={it} />
      case 'tool':
        return <ToolCard item={it} detailed={detailed} />
      case 'approval':
        return it.proposal ? <ProposalCard item={it} proposal={it.proposal} onAnswer={approve} /> : <ApprovalCard item={it} onAnswer={approve} />
      case 'ask':
        return <AskRow item={it} onAsk={ask} />
      case 'error':
        return <ErrorCard item={it} onRetry={retry} />
      case 'notice':
        return <div className="text-center text-xs text-ink-faint">{it.text}</div>
      case 'moonsHand':
        return <MoonsHandLine item={it} pattern={moonsPattern ?? 'build'} />
      case 'moonsTalk':
        return <MoonsTalk item={it} pattern={moonsPattern ?? 'build'} live={liveMoons.has(it.id)} />
      case 'moonsPlan':
        return <MoonsPlanCard item={it} pattern={moonsPattern ?? 'plan'} />
      case 'moonsCompare':
        return <MoonsCompareCard item={it} pattern={moonsPattern ?? 'reviews'} />
      case 'moonsEnded':
        return <MoonsEndedLine item={it} />
    }
  }
}
