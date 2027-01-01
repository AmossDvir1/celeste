import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react'
import { MessageSquare, Smartphone, Square, X } from 'lucide-react'
import { moodOf, type Star } from '@shared/star'
import { describeVoice, VOICE_TEXT } from '@shared/voice'
import { Modal } from '@/components/Dialog'
import { DropZone, useAttachments } from '@/features/chat/attachments'
import { useSessions } from '@/stores/sessions'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'
import { useHow, useVoice } from '@/stores/voice'
import { Row } from '@/features/compact/CompactHome'
import { StarView } from './StarView'
import { TaskChip } from './TaskChip'
import { SayMore, useLiveFiles, VoicePanel } from './VoicePanel'

/** Very different things, so it is clear that it is not made for one of them. */
const EXAMPLES = ['Sort my Downloads folder by what the files are', 'Compare three laptops and put them in a table', 'Play something calm and turn on Night light']

/** In a low window the star is smaller, so that all of it fits over the planet. */
const onResize = (tell: () => void) => {
  window.addEventListener('resize', tell)
  return () => window.removeEventListener('resize', tell)
}
const isLow = () => window.innerHeight < 780

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** The mode of its own: the star, what it is asked for, and how that goes (docs/plans/VOICE_CONTROL_PLAN.md, 5.1). */
export function VoiceScreen({ compact = false }: { compact?: boolean }) {
  const { now, stop, text, setText, from, setFrom } = useVoice()
  const setMode = useUi((s) => s.setMode)
  const open = useSessions((s) => s.open)
  const chat = useSessions((s) => (now.sessionId ? s.sessions[now.sessionId] : undefined))
  const star = useRef<Star | null>(null)
  const home = useRef<HTMLDivElement>(null)
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [typing, setTyping] = useState(false)
  const before = useAttachments('voice')
  const during = useLiveFiles()

  // It comes from the star that was pressed in a chat.
  useLayoutEffect(() => {
    const el = home.current
    if (!el || !from) return
    setFrom(null)
    if (calm()) return
    const to = el.getBoundingClientRect()
    const small = from.width / to.width
    const [dx, dy] = [from.x - (to.x + to.width / 2), from.y - (to.y + to.height / 2)]
    el.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${small})` },
        { transform: `translate(${dx * 0.42 + 40}px, ${dy * 0.4 - 40}px) scale(${small + (1 - small) * 0.5})`, offset: 0.5 },
        { transform: 'none' }
      ],
      { duration: 700, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' }
    )
  }, [from, setFrom])
  useEffect(() => () => clearTimeout(rest.current), [])

  /** It looks at the mouse, and after a moment where it likes. */
  const follow = (e: PointerEvent) => {
    const el = home.current
    if (!el || now.on) return
    const b = el.getBoundingClientRect()
    const [dx, dy] = [e.clientX - (b.x + b.width / 2), e.clientY - (b.y + b.height / 2)]
    const far = Math.max(Math.hypot(dx, dy), 160)
    star.current?.look({ x: (dx / far) * 0.85, y: (dy / far) * 0.85 })
    clearTimeout(rest.current)
    rest.current = setTimeout(() => star.current?.look(null), 1600)
  }

  const said = now.state ? describeVoice(now.state) : null
  const ended = !now.on && said
  const how = useHow()
  // A phone is the remote: then it is there that they write, and here it can only be watched and stopped.
  const waits = now.by ? VOICE_TEXT.remoteWaits : how === 'free' ? 'I am listening. What should I do?' : 'What should I do for you?'
  const headline = said?.line || (now.on && now.state?.kind !== 'ready' ? 'Getting ready…' : now.on ? waits : 'What should I do for you?')
  const low = useSyncExternalStore(onResize, isLow)
  const size = compact ? 150 : low ? 170 : 240

  return (
    <DropZone onFiles={(files) => void (now.by ? undefined : (now.on ? during : before).add(files))} className="h-full">
      <div className="relative flex h-full min-h-0 flex-col overflow-hidden" onPointerMove={follow}>
        <div className="voice-sky" />
        <div className="relative min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-[min(640px,calc(100%-32px))] flex-col items-center justify-center py-6 pb-20">
            <div ref={home} style={{ width: size, height: size }}>
              <StarView size={size} mood={now.on || ended ? moodOf(now.state) : typing && text ? 'listening' : 'ready'} onStar={(s) => (star.current = s)} />
            </div>
            <div aria-live="polite" className="flex w-full flex-col items-center text-center">
              {now.on && (now.by || now.phone) && (
                <p className="mb-2 flex items-center gap-2 text-base font-medium text-accent-text">
                  <Smartphone className="h-4 w-4" /> {now.phone ? (now.by ? VOICE_TEXT.phoneItself(now.phone) : VOICE_TEXT.phoneOn(now.phone)) : VOICE_TEXT.remote(now.by ?? '')}
                </p>
              )}
              {now.on && said?.heard && (
                <p dir="auto" className="mb-1.5 line-clamp-2 max-w-[560px] text-base text-ink-muted">
                  {said.heard}
                </p>
              )}
              <h1 key={headline} dir="auto" className={`voice-words line-clamp-4 text-balance text-ink ${compact || (ended && headline.length > 60) ? 'text-xl' : 'text-2xl'} leading-[1.2] font-light tracking-[-0.015em]`}>
                {headline}
              </h1>
            </div>

            {now.on && now.task && <TaskChip task={now.task} said={headline} />}

            {(now.on || (ended && chat)) && (
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {chat && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode(chat.mode)
                      open(chat.id)
                    }}
                    className="voice-chip flex h-10 items-center gap-2 rounded-full px-4 text-base text-ink"
                  >
                    <MessageSquare className="h-4 w-4" /> {chat.mode === 'voice' ? 'Open the session' : 'Open the chat'}
                  </button>
                )}
                {now.on && (
                  <button type="button" onClick={stop} className="flex h-10 items-center gap-2 rounded-full border border-danger px-4 text-base text-danger hover:bg-danger/10">
                    <Square className="h-3.5 w-3.5 fill-current" /> Stop
                  </button>
                )}
              </div>
            )}

            {now.on && !now.by && (
              <div className="mt-6 w-full">
                <SayMore files={during} />
              </div>
            )}

            {!now.on && (
              <div className="mt-6 w-full">
                <VoicePanel files={before} onTyping={setTyping} />
                {!ended && !text && !compact && (
                  <div className="mt-6 flex flex-wrap justify-center gap-2">
                    {EXAMPLES.map((e) => (
                      <button key={e} type="button" onClick={() => setText(e)} className="voice-chip rounded-full px-3.5 py-2 text-base text-ink-soft">
                        {e}
                      </button>
                    ))}
                  </div>
                )}
                {!ended && !text && <Knows />}
                {compact && <Recent />}
              </div>
            )}
          </div>
        </div>
      </div>
    </DropZone>
  )
}

/** What they told an assistant about themself, so that it does not ask again. A cross takes it away. */
function Knows() {
  const list = useSettings((s) => s.voiceKnows)
  const set = useSettings((s) => s.set)
  if (!list.length) return null
  return (
    <section aria-label="What I remember" className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-sm text-ink-muted">
      <span>I remember</span>
      {list.map((k) => (
        <span key={k.what} className="voice-chip flex h-7 max-w-[260px] items-center gap-1.5 rounded-full pr-1 pl-3 text-ink-soft">
          <span dir="auto" className="truncate" title={k.is}>
            {k.what}: {k.is}
          </span>
          <button type="button" aria-label={`Forget “${k.what}”`} onClick={() => set({ voiceKnows: list.filter((x) => x !== k) })} className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-ink-muted hover:text-ink">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
    </section>
  )
}

/** The last sessions, for the small window, which has no list beside it. */
function Recent() {
  const sessions = useSessions((s) => s.sessions)
  const mine = Object.values(sessions)
    .filter((s) => s.mode === 'voice' && !s.parentId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 3)
  if (!mine.length) return null
  return (
    <section aria-label="Recent sessions" className="mt-5 rounded-xl bg-panel/60 py-1">
      <ul>
        {mine.map((s) => (
          <Row key={s.id} s={s} />
        ))}
      </ul>
    </section>
  )
}

/** The same in a chat: the chat's own assistant does it, with all that was said there. */
export function VoiceDialog() {
  const chat = useVoice((s) => s.chat)
  const setChat = useVoice((s) => s.setChat)
  const known = useSessions((s) => !!chat && !!s.sessions[chat])
  return (
    <Modal open={known} onOpenChange={(open) => !open && setChat(null)} title="What should I do for you?" className="w-[min(640px,calc(100vw-32px))]" hideTitle>
      {chat && known && (
        <div className="relative flex flex-col items-center px-6 pt-4 pb-7">
          <StarView size={132} mood="ready" />
          <p className="mb-4 text-center text-xl leading-tight font-light text-ink">What should I do for you?</p>
          <VoicePanel sessionId={chat} onStarted={() => setChat(null)} />
        </div>
      )}
    </Modal>
  )
}

/** The star in a message box. On a home page it opens the mode of its own, and in a chat the dialog. What was written comes along. */
export function StarButton({ sessionId, text, onTaken, size }: { /** Not there on a home page, and for a chat of two assistants: then the task gets a chat of its own. */ sessionId?: string; text: string; onTaken: () => void; size: number }) {
  const on = useVoice((s) => s.now.on)
  const setMode = useUi((s) => s.setMode)
  return (
    <button
      type="button"
      aria-label="Do it on this computer"
      title="Do it on this computer: it sees the screen, opens programs and works in them for you"
      onClick={(e) => {
        const { setText, setChat, setFrom } = useVoice.getState()
        if (text.trim()) {
          setText(text)
          onTaken()
        }
        if (sessionId) return setChat(sessionId)
        const b = e.currentTarget.getBoundingClientRect()
        setFrom({ x: b.x + b.width / 2, y: b.y + b.height / 2, width: size * 1.35 })
        useSessions.getState().home('voice')
        setMode('voice')
      }}
      className="relative grid shrink-0 place-items-center rounded-full transition-colors hover:bg-accent-soft"
      style={{ width: size, height: size }}
    >
      {/* Its light reaches past the button. */}
      <StarView size={Math.round(size * 1.35)} mood={on ? 'working' : 'ready'} className="pointer-events-none absolute" />
    </button>
  )
}
