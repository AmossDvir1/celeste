import { useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, CheckCheck, ChevronDown, ChevronRight, CircleAlert, MessageSquare, Moon, Plus, X } from 'lucide-react'
import type { Effort, VendorId } from '@shared/agent'
import { MOON_PATTERN_ORDER, PATTERNS, moonName, otherSeat, type Finding, type MoonPattern, type MoonsInfo, type Seat } from '@shared/moons'
import type { PhoneModelChoice } from '@shared/phone'
import { endedText } from '@/features/moons/ended'
import { seatLook, useMoonTheme, type SeatLook } from '@/features/moons/look'
import { MoonMark } from '@/features/moons/MoonMark'
import { MoonsStage } from '@/features/moons/MoonsStage'
import { roleColor } from '@/features/moons/palette'
import type { MoonsMessage, Session, TimelineItem } from '@/stores/types'
import { ModelChip } from './ModelPicker'
import { computerNow, noMoonsYet, useApp } from './store'
import { buzz } from './ui'

/*
 * Two Moons on the phone (docs/plans/TWO_MOONS_PLAN.md): starting one, its header, the live sky, what is in the thread, and "@". The sky, its
 * scenes and the characters are the computer's own (MoonsStage); the rest is drawn here, for a narrow screen and a finger.
 */

type Item<K extends TimelineItem['kind']> = Extract<TimelineItem, { kind: K }>
type Sessions = Record<string, Session>

const layer = () => document.querySelector('.app') ?? document.body
const both = (pattern: MoonPattern): string => `${moonName(pattern, 0)} and ${moonName(pattern, 1)}`

/** The two moons of a chat, or none when it is an ordinary one. */
function useLooks(pattern: MoonPattern | undefined): SeatLook[] {
  const theme = useMoonTheme()
  return useMemo(() => (pattern ? ([0, 1] as Seat[]).map((seat) => seatLook(pattern, seat, theme)) : []), [pattern, theme])
}

/** The chat that has this session as its second moon, if it is one. */
export function moonsParent(sessions: Sessions, s: Session | undefined): Session | undefined {
  const parent = s?.parentId ? sessions[s.parentId] : undefined
  return parent?.moons?.childId === s?.id ? parent : undefined
}

/** Who a session's own answers are from: the pen in the chat, the other moon in the second moon's own session. */
function seatOf(sessions: Sessions, id: string): { pattern: MoonPattern; seat: Seat } | null {
  const s = sessions[id]
  if (s?.moons) return { pattern: s.moons.pattern, seat: PATTERNS[s.moons.pattern].pen }
  const parent = moonsParent(sessions, s)
  return parent?.moons ? { pattern: parent.moons.pattern, seat: otherSeat(parent.moons.pattern) } : null
}

/** What the chat list says while a chat with two moons works. The phone knows this of every chat, also of one it has not opened. */
export function moonsDoing(sessions: Sessions, s: Session): string | null {
  if (!s.moons || s.status === 'idle') return null
  const { pattern, childId } = s.moons
  const child = sessions[childId]
  const childWorks = child !== undefined && child.status !== 'idle'
  if (pattern === 'reviews' && childWorks) return 'Both are reviewing'
  return `${moonName(pattern, childWorks ? otherSeat(pattern) : PATTERNS[pattern].pen)} is working`
}

/** The icon of such a chat in the list: the two moons, in their colors. (Not the characters: they would load the 3D library for a list.) */
export function MoonsDots({ pattern }: { pattern: MoonPattern }) {
  const theme = useMoonTheme()
  const roles = PATTERNS[pattern].roles
  return (
    <span className="mo-dots" role="img" aria-label="Two Moons">
      <i style={{ background: roleColor(roles[0], false, theme).mid }} />
      <i style={{ background: roleColor(roles[1], roles[0] === roles[1], theme).mid }} />
    </span>
  )
}

const Faces = ({ looks, size }: { looks: SeatLook[]; size: number }) => (
  <span className="mo-faces" style={{ ['--s' as string]: `${size}px` }}>
    {looks.map((l) => (
      <MoonMark key={l.seat} role={l.role} second={l.second} size={size} />
    ))}
  </span>
)

/* ---------- a sheet ---------- */

function Sheet({ label, title, onClose, children, foot }: { label: string; title: string; onClose: () => void; children: ReactNode; foot?: (close: () => void) => ReactNode }) {
  const [leaving, setLeaving] = useState(false)
  const close = () => {
    setLeaving(true)
    setTimeout(onClose, 200)
  }
  return createPortal(
    <div className={`card-layer${leaving ? ' out' : ''}`}>
      <div className="scrim" onClick={close} />
      <div className="sheet tall" role="dialog" aria-label={label}>
        <div className="handle" />
        <h1 className="h-l" style={{ fontSize: 20, margin: '2px 0 8px' }}>
          {title}
        </h1>
        <div className="mlist">{children}</div>
        {foot?.(close)}
      </div>
    </div>,
    layer()
  )
}

function ModelRow({ look, children, note }: { look: SeatLook; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="mo-model">
      <MoonMark role={look.role} second={look.second} size={38} />
      <span className="grow">
        <b>{look.name}</b>
        {note}
      </span>
      {children}
    </div>
  )
}

/* ---------- starting one ---------- */

export interface MoonsDraft {
  pattern: MoonPattern
  /** The other moon's model. Null: the same as the chat's. */
  other: PhoneModelChoice | null
}

interface ChipModel {
  model: string
  effort: Effort | null
}

/** In New chat: adds a second moon, says what should happen, and lets each have a model of its own. The chat's model is the pen's. */
export function MoonsChip({ draft, onChange, pen, penVendor, onPen }: { draft: MoonsDraft | null; onChange: (draft: MoonsDraft | null) => void; pen: ChipModel | null; penVendor?: VendorId; onPen: (choice: PhoneModelChoice) => void }) {
  const online = useApp((s) => s.linkState === 'connected')
  const tooOld = useApp((s) => !!s.boot && !s.boot.moons)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={`mchip${draft ? ' on' : ''}`}
        aria-label={draft ? `Two Moons: ${PATTERNS[draft.pattern].label}` : 'Add a second moon'}
        disabled={!online}
        onClick={() => {
          buzz(5)
          if (tooOld) return useApp.getState().say(noMoonsYet(useApp.getState()))
          if (!draft) onChange({ pattern: 'build', other: null })
          setOpen(true)
        }}
      >
        {draft ? <Moon size={14} /> : <Plus size={14} />}
        <span className="nm">{draft ? PATTERNS[draft.pattern].label : 'Second moon'}</span>
        {draft && <ChevronDown size={14} className="faint" />}
      </button>
      {open && draft && <StartSheet draft={draft} onChange={onChange} pen={pen} penVendor={penVendor} onPen={onPen} onClose={() => setOpen(false)} />}
    </>
  )
}

function StartSheet({ draft, onChange, pen, penVendor, onPen, onClose }: { draft: MoonsDraft; onChange: (draft: MoonsDraft | null) => void; pen: ChipModel | null; penVendor?: VendorId; onPen: (choice: PhoneModelChoice) => void; onClose: () => void }) {
  const looks = useLooks(draft.pattern)
  const penSeat = PATTERNS[draft.pattern].pen
  const none: ChipModel = { model: 'Choose a model', effort: null }
  return (
    <Sheet
      label="Two Moons"
      title="Two Moons"
      onClose={onClose}
      foot={(close) => (
        <div className="btnrow" style={{ marginTop: 16 }}>
          <button
            className="btn tonal"
            onClick={() => {
              close()
              // After the sheet has gone: it is drawn from the draft.
              setTimeout(() => onChange(null), 200)
            }}
          >
            Remove
          </button>
          <button className="btn primary" onClick={close}>
            Done
          </button>
        </div>
      )}
    >
      <div role="radiogroup" aria-label="What should happen">
        {MOON_PATTERN_ORDER.map((p) => (
          <PatternRow
            key={p}
            pattern={p}
            on={p === draft.pattern}
            onPick={() => {
              buzz(6)
              onChange({ ...draft, pattern: p })
            }}
          />
        ))}
      </div>
      <div className="mgroup" style={{ marginTop: 16 }}>
        Models
      </div>
      {looks.map((l) => (
        <ModelRow key={l.seat} look={l}>
          {l.seat === penSeat ? (
            <ModelChip value={pen ?? none} vendor={penVendor} onChange={onPen} />
          ) : (
            <ModelChip value={draft.other?.model ? { model: draft.other.model, effort: draft.other.effort ?? null } : (pen ?? none)} vendor={draft.other ? undefined : penVendor} onChange={(other) => onChange({ ...draft, other })} />
          )}
        </ModelRow>
      ))}
    </Sheet>
  )
}

function PatternRow({ pattern, on, onPick }: { pattern: MoonPattern; on: boolean; onPick: () => void }) {
  const looks = useLooks(pattern)
  const def = PATTERNS[pattern]
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={def.label} className={`mo-pattern${on ? ' on' : ''}`} onClick={onPick}>
      <Faces looks={looks} size={34} />
      <span className="grow">
        <b>{def.label}</b>
        <span className="s">{def.says}</span>
      </span>
      {on && <Check size={18} className="pick" />}
    </button>
  )
}

/* ---------- the header of the chat ---------- */

/** In the chat's header: the two faces, the one that works lit. It opens a sheet with each moon's model. */
export function MoonsButton({ session, moons }: { session: Session; moons: MoonsInfo }) {
  const child = useApp((s) => s.sessions[moons.childId])
  const looks = useLooks(moons.pattern)
  const [open, setOpen] = useState(false)
  const def = PATTERNS[moons.pattern]
  const pen = def.pen
  // No event marks the pen's first step: a chat that works without a turn is the pen at work, or both reviewers.
  const busy = session.status !== 'idle'
  const all = busy && moons.pattern === 'reviews' && session.moonsTurn?.step !== 'answer'
  const at: Seat | undefined = busy ? (session.moonsTurn?.seat ?? pen) : undefined
  return (
    <>
      <button
        type="button"
        className="mo-head"
        aria-label={`${both(moons.pattern)}. Models`}
        onClick={() => {
          buzz(5)
          setOpen(true)
        }}
      >
        {looks.map((l) => (
          <span key={l.seat} className={busy && !all && at !== l.seat ? 'dim' : undefined}>
            <MoonMark role={l.role} second={l.second} size={30} />
          </span>
        ))}
      </button>
      {open && (
        <Sheet
          label={both(moons.pattern)}
          title={def.label}
          onClose={() => setOpen(false)}
          foot={(close) => (
            <button className="btn primary block" style={{ marginTop: 16 }} onClick={close}>
              Done
            </button>
          )}
        >
          <p className="small muted" style={{ margin: '0 6px 10px' }}>
            {def.says}
          </p>
          {looks.map((l) => {
            const who = l.seat === pen ? session : child
            return (
              <ModelRow
                key={l.seat}
                look={l}
                note={
                  l.seat !== pen &&
                  child && (
                    <button type="button" className="mo-link" onClick={() => void useApp.getState().openChat(child.id)}>
                      <MessageSquare size={13} /> Its own chat
                    </button>
                  )
                }
              >
                {who && <ModelChip value={{ model: who.model, effort: who.effort }} vendor={who.vendor} only={who.vendor} onChange={(c) => void useApp.getState().setModel(who.id, c)} />}
              </ModelRow>
            )
          })}
          <p className="small faint" style={{ margin: '10px 6px 0' }}>
            A change takes effect on its next turn.
          </p>
        </Sheet>
      )}
    </>
  )
}

/* ---------- the live sky ---------- */

/** The moons at work, above the message box: the computer's own stage, laid out for a phone. With the keyboard up it is one line. */
export function MoonsSky({ session, moons }: { session: Session; moons: MoonsInfo }) {
  const child = useApp((s) => s.sessions[moons.childId])
  const actions = useMemo(
    () => ({
      answer: (id: string, requestId: string, allow: boolean) => {
        buzz(allow ? 12 : 6)
        void useApp.getState().approve(id, requestId, allow)
      },
      open: (id: string) => void useApp.getState().openChat(id)
    }),
    []
  )
  return <MoonsStage session={session} child={child} touch now={computerNow} actions={actions} />
}

/** The talk of the run that is going on is in the sky, so it is left out of the thread until the run ends. */
export function liveTalk(s: Session): Set<string> {
  const ids = new Set<string>()
  if (s.moonsTurn == null) return ids
  for (let i = s.items.length - 1; i >= 0; i--) {
    const it = s.items[i]!
    if (it.kind === 'user') break
    if (it.kind === 'moonsTalk') ids.add(it.id)
  }
  return ids
}

/* ---------- in the thread ---------- */

/** Whose answer it is, over an answer in a chat with two moons (or in the second moon's own chat). */
export function MoonWho({ sessionId }: { sessionId: string }) {
  const at = useApp((s) => {
    const who = seatOf(s.sessions, sessionId)
    return who ? `${who.pattern}:${who.seat}` : ''
  })
  const [pattern, seat] = at.split(':')
  const looks = useLooks(at ? (pattern as MoonPattern) : undefined)
  const look = looks[Number(seat)]
  if (!look) return null
  return (
    <div className="mo-who">
      <MoonMark role={look.role} second={look.second} size={24} />
      {look.name}
    </div>
  )
}

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const where = (f: { file?: string; line?: number }): string => (f.file ? `${f.file}${f.line !== undefined ? `:${f.line}` : ''}` : '')

export function MoonsThread({ it, sessionId }: { it: Item<'moonsHand' | 'moonsTalk' | 'moonsPlan' | 'moonsCompare' | 'moonsEnded'>; sessionId: string }) {
  const pattern: MoonPattern = useApp((s) => s.sessions[sessionId]?.moons?.pattern ?? 'build')
  const looks = useLooks(pattern) as [SeatLook, SeatLook]
  switch (it.kind) {
    case 'moonsHand':
      return <Hand it={it} looks={looks} />
    case 'moonsTalk':
      return <Talk it={it} looks={looks} />
    case 'moonsPlan':
      return <Plan it={it} look={looks[0]} />
    case 'moonsCompare':
      return <Compare it={it} looks={looks} />
    case 'moonsEnded':
      return <Ended it={it} />
  }
}

function Hand({ it, looks }: { it: Item<'moonsHand'>; looks: [SeatLook, SeatLook] }) {
  const from = looks[it.from]
  const to = looks[it.to]
  return (
    <div className="mo-hand">
      <span>
        <b>{from.name}</b> hands {it.what} to <b>{to.name}</b>
      </span>
      <i aria-hidden style={{ background: `linear-gradient(90deg, rgb(${from.color.g}), rgb(${to.color.g}))`, color: `rgb(${to.color.g})` }} />
    </div>
  )
}

function Bubble({ m, look, name }: { m: MoonsMessage; look: SeatLook; name: boolean }) {
  return (
    <div className={`mo-msg ${m.seat === 1 ? 'r' : 'l'}`}>
      {name && <span className="nm">{look.name}</span>}
      <div className="mo-bb" style={{ ['--g' as string]: look.color.g }}>
        {(m.file || m.code) && (
          <span className="qt">
            {m.file && <small>{where(m)}</small>}
            {m.code}
          </span>
        )}
        {m.text}
        <span className="at">
          {m.fixed && (
            <span className="fixed">
              <Check size={11} /> Fixed
            </span>
          )}
          {clock(m.at)}
          <CheckCheck size={14} style={{ color: `rgb(${look.color.g})` }} aria-hidden />
        </span>
      </div>
    </div>
  )
}

/** What the moons said to each other in a run, folded to its last line. What one said to the person is the answer itself, so it stays open. */
function Talk({ it, looks }: { it: Item<'moonsTalk'>; looks: [SeatLook, SeatLook] }) {
  const toPerson = it.messages.length > 0 && it.messages.every((m) => m.to === 'person')
  const [touched, setTouched] = useState<boolean | null>(null)
  const open = touched ?? toPerson
  const last = it.messages[it.messages.length - 1]
  const n = it.messages.length
  const names = `${looks[0].name} and ${looks[1].name}`
  return (
    <div className="mo-talk" role="group" aria-label={`${names} talking`}>
      <button type="button" className="mo-talk-h" aria-expanded={open} onClick={() => setTouched(!open)}>
        <Faces looks={looks} size={26} />
        <span className="grow">
          <b>{names}</b>
          {!open && last && <span className="s">{last.text.replace(/\s+/g, ' ').trim()}</span>}
        </span>
        <em>{n}</em>
        <ChevronRight size={16} className={open ? 'open' : ''} aria-hidden />
      </button>
      {open && (
        <div className="mo-talk-b">
          {it.messages.map((m, i) => (
            <Bubble key={m.id} m={m} look={looks[m.seat]} name={it.messages[i - 1]?.seat !== m.seat} />
          ))}
        </div>
      )}
    </div>
  )
}

function Plan({ it, look }: { it: Item<'moonsPlan'>; look: SeatLook }) {
  return (
    <div className="mo-card" role="group" aria-label="The plan" style={{ ['--g' as string]: look.color.g }}>
      <div className="mo-who">
        <MoonMark role={look.role} second={look.second} size={24} />
        The plan
      </div>
      {it.say && <p>{it.say}</p>}
      <ol>
        {it.steps.map((step, i) => (
          <li key={i}>{step}</li>
        ))}
      </ol>
      {it.agreed && (
        <div className="ok">
          <Check size={15} /> You agreed
        </div>
      )}
    </div>
  )
}

function Found({ title, list, looks }: { title: string; list: Finding[]; looks: SeatLook[] }) {
  if (list.length === 0) return null
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ul>
        {list.map((f, i) => (
          <li key={i}>
            <span className="mo-dots sm" aria-hidden>
              {looks.map((l) => (
                <i key={l.seat} style={{ background: `rgb(${l.color.g})` }} />
              ))}
            </span>
            <span className="grow">
              {f.file && <small className="mono">{where(f)}</small>}
              {f.text}
              {f.code && <code className="cd">{f.code}</code>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Compare({ it, looks }: { it: Item<'moonsCompare'>; looks: [SeatLook, SeatLook] }) {
  const [a, b] = looks
  return (
    <div className="mo-card plain" role="group" aria-label="What the two reviews found">
      {it.both.length + it.first.length + it.second.length === 0 && <p>Neither found anything.</p>}
      <Found title="Found by both" list={it.both} looks={looks} />
      <Found title={`Only ${a.name}`} list={it.first} looks={[a]} />
      <Found title={`Only ${b.name}`} list={it.second} looks={[b]} />
    </div>
  )
}

function Ended({ it }: { it: Item<'moonsEnded'> }) {
  const text = endedText(it)
  if (!text) return null
  const bad = it.why === 'failed' || it.why === 'unread'
  const Icon = bad ? CircleAlert : it.why === 'stopped' || it.why === 'declined' ? X : Check
  return (
    <div className={`mo-ended${bad ? ' bad' : ''}`} role="note">
      <span>
        <Icon size={14} aria-hidden /> {text}
      </span>
      {it.why === 'failed' && it.note && <small>{it.note}</small>}
    </div>
  )
}

/* ---------- "@" ---------- */

/** The "@" row over the message box: the two moons, for a message to one of them alone. Shown while only "@" and a part of a name are typed. */
export function MentionRow({ pattern, text, onPick }: { pattern: MoonPattern; text: string; onPick: (text: string) => void }) {
  const looks = useLooks(pattern)
  const q = /^@(\S*)$/.exec(text)
  const list = q ? looks.filter((l) => l.name.toLowerCase().includes((q[1] as string).toLowerCase())) : []
  if (list.length === 0) return null
  return (
    <div className="mo-at" role="listbox" aria-label="Message one of them">
      {list.map((l) => (
        <button
          key={l.seat}
          type="button"
          role="option"
          aria-selected={false}
          aria-label={l.name}
          style={{ ['--g' as string]: l.color.g }}
          // The keyboard stays up.
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            buzz(5)
            onPick(`@${l.name} `)
          }}
        >
          <MoonMark role={l.role} second={l.second} size={26} />
          {l.name}
        </button>
      ))}
    </div>
  )
}
