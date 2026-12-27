import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, ArrowUp, Check, ChevronDown, ChevronRight, Keyboard, LoaderCircle, MessageSquare, Monitor, MonitorSmartphone, Play, RefreshCw, Smartphone, Square, Volume2, VolumeX, Wifi } from 'lucide-react'
import { StarView } from '@/features/voice/StarView'
import { DESKTOP_SLIDER, describeDuration } from '@shared/desktop'
import type { PhoneMethod, PhoneRemote, PhoneRemoteAnswer, PhoneRemoteAsk, PhoneRemoteInfo } from '@shared/phone'
import { moodOf, type Star } from '@shared/star'
import { VOICE_LIMITS, VOICE_TEXT, describeVoice, windowChoices, type VoiceQuestion } from '@shared/voice'
import { AddButton } from '../AddMenu'
import { Chips, pastedFiles, useAttachments } from '../Attach'
import { controlHere, stopHere } from '../here'
import { abilities, isNative } from '../native'
import { mouth } from '../mouth'
import { computerNow, useApp } from '../store'
import { TalkButton, useTalking } from '../talk'
import { Shimmer, buzz } from '../ui'
import { LiveScreen } from '../Watch'
import { Head, useComposerArea } from './Chat'

/*
 * This phone as the remote for the computer (docs/plans/VOICE_CONTROL_PLAN.md, 7.1). What is written here does what the same words do on the computer's own
 * bar, under the same rules, and all of that runs there: this only sends the words, the voice, the answers, Continue and Stop.
 */

const message = (err: unknown) => (err instanceof Error ? err.message : 'That did not reach the computer.')
const useComputer = () => useApp((s) => s.boot?.computer ?? s.pairing?.computer.name ?? 'your computer')

/** The way in, in the list of chats. */
export function RemoteRow() {
  const now = useApp((s) => s.remote)
  const go = useApp((s) => s.go)
  const computer = useComputer()
  const about = !now?.on ? 'Say what to do there, and watch it' : now.mine ? (now.question ? 'It asks you something' : now.phone ? 'On this phone now' : 'On now. Tap to go on') : now.by ? `${now.by} is controlling it` : 'Somebody is controlling it there'
  return (
    <button className="card row tap" style={{ width: 'calc(100% - 32px)', textAlign: 'left', margin: '4px 16px 6px', position: 'relative', zIndex: 1 }} onClick={() => go({ name: 'remote' })}>
      <span className={`ibox${now?.mine ? ' accent' : ''}`}>
        <MonitorSmartphone size={18} />
      </span>
      <div className="grow">
        <div className="t">Control {computer}</div>
        <div className="s">{about}</div>
      </div>
      {now?.mine ? <span className="dot pink live" /> : <ChevronRight size={18} className="faint" />}
    </button>
  )
}

/** Celeste's voice on this phone, on or off. Not there when nobody talks, or when Celeste is older than that. */
function VoiceSwitch() {
  const on = useApp((s) => (s.remote?.mine ? s.remote.aloud : undefined))
  const online = useApp((s) => s.linkState === 'connected')
  if (on === undefined) return null
  const turn = async () => {
    const { link, setPrefs, say } = useApp.getState()
    const show = (aloud: boolean) => useApp.setState((s) => (s.remote?.mine ? { remote: { ...s.remote, aloud } } : {}))
    buzz(6)
    if (on) mouth.hush()
    show(!on)
    try {
      if (!link) throw new Error('There is no connection to the computer.')
      await link.call('phone.remoteHear', !on)
      setPrefs({ hear: !on })
    } catch (err) {
      show(on)
      say(message(err))
    }
  }
  return (
    <button className="iconbtn" aria-label="Its voice" aria-pressed={on} disabled={!online} onClick={() => void turn()}>
      {on ? <Volume2 size={20} /> : <VolumeX size={20} />}
    </button>
  )
}

export function Remote() {
  const now = useApp((s) => s.remote)
  const link = useApp((s) => s.link)
  const known = useApp((s) => !!s.boot)
  const online = useApp((s) => s.linkState === 'connected')
  const connecting = useApp((s) => s.linkState === 'connecting')
  const go = useApp((s) => s.go)
  const computer = useComputer()
  const [info, setInfo] = useState<PhoneRemoteInfo | null>(null)
  const [why, setWhy] = useState('')
  const [round, setRound] = useState(0)
  const again = useCallback(() => setRound((n) => n + 1), [])
  const can = !!now
  const on = !!now?.on
  const mine = on && !!now?.mine

  // What is open there, and whether this phone may watch: read when the screen opens, when the line is back, and when something began or ended.
  useEffect(() => {
    if (!link || !online || !can) return
    let live = true
    setWhy('')
    link.call<PhoneRemoteInfo>('phone.remote').then(
      (got) => live && setInfo(got),
      (err: unknown) => live && (setInfo(null), setWhy(message(err)))
    )
    return () => void (live = false)
  }, [link, online, can, on, round])
  useEffect(() => {
    const look = () => !document.hidden && again()
    document.addEventListener('visibilitychange', look)
    return () => document.removeEventListener('visibilitychange', look)
  }, [again])

  const stop = () => {
    buzz(12)
    if (mine && now?.phone) stopHere()
    link?.call('phone.remoteStop').catch(() => useApp.getState().say('Stop did not reach the computer. Press Stop there, or Ctrl+Alt+Esc.'))
  }

  return (
    <>
      <Head
        title={mine && now?.phone ? 'Control this phone' : `Control ${computer}`}
        sub={!online ? 'No connection' : mine ? (now?.phone ? 'Say it, or write it, over any app' : 'You are controlling it') : on ? 'In use' : 'From this phone'}
        onBack={() => go({ name: 'home', tab: 'chats' }, 'back')}
        live={online}
        extra={
          // On this phone its bar lies over the place where this would be.
          on && now?.by && !(mine && now.phone) ? (
            <>
              <VoiceSwitch />
              <button className="btn sm danger" style={{ marginRight: 8 }} onClick={stop}>
                <Square size={13} fill="currentColor" /> Stop
              </button>
            </>
          ) : undefined
        }
      />
      {!online && (
        <div className="strip off" role="status">
          <Wifi size={18} />
          <span className="grow">{connecting ? <Shimmer>Connecting to {computer}</Shimmer> : `No connection to the computer.${mine ? ' What it is doing now it still finishes. Nothing new begins, and after five minutes it ends.' : ''}`}</span>
          {!connecting && (
            <button className="btn text sm" onClick={() => useApp.getState().connect()}>
              Retry
            </button>
          )}
        </div>
      )}
      {!known ? (
        <div className="empty">
          <Shimmer>Looking for {computer}</Shimmer>
        </div>
      ) : !now ? (
        <div className="rm-other">Celeste on {computer} cannot be controlled from a phone yet. Restart or update it there.</div>
      ) : mine && now.phone ? (
        <OnThisPhone now={now} onStop={stop} />
      ) : mine ? (
        <Running now={now} watch={!!info?.watch} asked={!!info} online={online} onStop={stop} />
      ) : on ? (
        <div className="rm-other rm">
          <div className="voice-sky" />
          <StarView size={132} mood="working" />
          <p>{now.by ? `${now.by} is controlling ${computer}. You can stop it from here.` : VOICE_TEXT.remoteHere}</p>
        </div>
      ) : (
        <Start now={now} info={info} why={why || info?.why || ''} online={online} onAgain={again} />
      )}
    </>
  )
}

/** The card before it begins: what it may use, for how long, and what that means. */
function Start({ now, info, why, online, onAgain }: { now: PhoneRemote; info: PhoneRemoteInfo | null; why: string; online: boolean; onAgain: () => void }) {
  const link = useApp((s) => s.link)
  const openChat = useApp((s) => s.openChat)
  const known = useApp((s) => !!now.sessionId && !!s.sessions[now.sessionId])
  const [picked, setPicked] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [minutes, setMinutes] = useState<number | null>(null)
  const [untilStopped, setUntilStopped] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  /** What has to be switched on before this phone can be controlled. */
  const [missing, setMissing] = useState<'switch' | 'access' | null>(null)

  const helper = info?.helper ?? null
  const choices = info ? [...(helper ? [{ kind: 'screen' as const }] : []), ...(info.phone && isNative ? [{ kind: 'phone' as const }] : []), ...windowChoices(info.windows)] : []
  const keyOf = (c: (typeof choices)[number]) => (c.kind === 'screen' || c.kind === 'phone' ? c.kind : c.kind === 'window' ? `window:${c.windowId}` : `app:${c.app}`)
  const nameOf = (c: (typeof choices)[number]) => (c.kind === 'screen' ? 'Whole computer' : c.kind === 'phone' ? 'This phone' : c.kind === 'window' ? c.title || c.app : `All windows of ${c.app}`)
  // One window is never chosen for them: which one is first in the list says nothing.
  const chosen = choices.find((c) => keyOf(c) === picked) ?? choices.find((c) => c.kind === 'screen')
  const whole = chosen?.kind === 'screen'
  const here = chosen?.kind === 'phone'
  const cannot = here ? (info?.phone?.why ?? '') : why
  // With a Gemini key quick things are done by name and at once, and an assistant does the big ones beside them.
  const quick = !!info?.quick
  const time = minutes ?? (quick && !whole ? DESKTOP_SLIDER.value : VOICE_LIMITS.jobMinutes)
  const howLong = untilStopped ? 'Until I stop it' : `For ${describeDuration(time * 60_000)}`

  const start = async () => {
    if (!link || !chosen || starting) return
    buzz(12)
    setStarting(true)
    setError('')
    setMissing(null)
    try {
      if (chosen.kind === 'phone') {
        const { control, controlAccess } = await abilities.get()
        if (!control || !controlAccess) return setMissing(control ? 'access' : 'switch')
        return await controlHere(useApp.getState().prefs.hear !== false)
      }
      const where = chosen.kind === 'screen' ? { kind: 'screen' as const } : { kind: chosen.kind, windowId: chosen.windowId }
      const got = await link.call<PhoneRemote>('phone.remoteBegin', { where, minutes: untilStopped ? DESKTOP_SLIDER.until : time, aloud: useApp.getState().prefs.hear !== false, ...(quick && whole ? { quick } : {}) } satisfies PhoneRemoteAsk)
      // It was told on the stream too, and that can be newer.
      if (!useApp.getState().remote?.mine) useApp.setState({ remote: got })
    } catch (err) {
      setError(message(err))
      onAgain()
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className="rm">
      <div className="voice-sky" />
      <div className="content">
        <div className="rm-star">
          <StarView size={132} mood={starting ? 'thinking' : 'ready'} />
        </div>
        {now.ended && (
          <div className="rm-nopic" role="status">
            {now.ended}
            {known && (
              <button className="btn text sm" style={{ height: 30, paddingInline: 6 }} onClick={() => void openChat(now.sessionId as string)}>
                Open the session
              </button>
            )}
          </div>
        )}
        {cannot ? (
          <div className="rm-other" role="status">
            {cannot}
            <button className="btn tonal sm" disabled={!online} onClick={onAgain}>
              Try again
            </button>
            {!!info?.phone && isNative && (
              <button className="btn text sm" onClick={() => setPicked(here ? '' : 'phone')}>
                {here ? 'Control the computer instead' : 'Control this phone instead'}
              </button>
            )}
          </div>
        ) : !info ? (
          <div className="empty">
            <Shimmer>Looking at what is open there</Shimmer>
          </div>
        ) : (
          <>
            <div className="approval rm-card">
              <button
                className="row tap"
                aria-haspopup="dialog"
                aria-label={`What it may use: ${chosen ? nameOf(chosen) : 'nothing chosen yet'}`}
                onClick={() => {
                  buzz(5)
                  setChoosing(true)
                  onAgain()
                }}
              >
                <span className={`ibox${chosen ? ' accent' : ''}`}>{whole ? <Monitor size={18} /> : here ? <Smartphone size={18} /> : <AppWindow size={18} />}</span>
                <div className="grow">
                  <div className="s">What it may use</div>
                  <div className="t">{chosen ? nameOf(chosen) : 'Choose a window'}</div>
                </div>
                <ChevronDown size={18} className="faint" />
              </button>
              {!here && (
                <div className="duration">
                  <label htmlFor="rm-minutes" className="how">
                    {howLong}
                  </label>
                  <input id="rm-minutes" type="range" aria-label={`How long: ${howLong.toLowerCase()}`} min={DESKTOP_SLIDER.min} max={DESKTOP_SLIDER.max} step={DESKTOP_SLIDER.step} value={time} disabled={untilStopped} onChange={(e) => setMinutes(Number(e.target.value))} />
                  <button type="button" role="checkbox" aria-checked={untilStopped} className="until" onClick={() => setUntilStopped(!untilStopped)}>
                    <span className={`box${untilStopped ? ' on' : ''}`}>{untilStopped && <Check size={14} />}</span>
                    <span>
                      Until I stop it <span className="faint">(it ends after five minutes with nothing asked)</span>
                    </span>
                  </button>
                </div>
              )}
            </div>
            {here && <p className="rm-small">{VOICE_TEXT.hereConsent}</p>}
            {here && (
              <p className="rm-small" style={{ marginBottom: 16 }}>
                Celeste’s bar comes along over every app, with Talk, Write and Stop on it.
              </p>
            )}
            {chosen && !here && (
              <p className="rm-small">
                {VOICE_TEXT.remoteConsent({ quick, whole, model: helper?.label ?? null, vendor: helper?.vendor ?? '', talk: info.talk === true })} It asks you here before it sends, buys or deletes something.
              </p>
            )}
            {!here && (
              <p className="rm-small" style={{ marginBottom: 16 }}>
                It cannot wake the computer or unlock it.{helper && !whole ? ' To have it open a program, choose the whole computer.' : ''}
                {info.talk === false ? ' To talk to it, save a Gemini key in Celeste on the computer: Settings, AI vendors.' : ''}
              </p>
            )}
          </>
        )}
      </div>
      {error && (
        <p className="rm-error" role="alert">
          {error}
        </p>
      )}
      {missing && (
        <p className="rm-error" role="alert">
          {missing === 'switch' ? 'Phone control is switched off on this phone.' : 'Android has to allow it first: Accessibility, Celeste phone control.'}
          <button className="btn text sm" onClick={() => (missing === 'switch' ? useApp.getState().go({ name: 'home', tab: 'phone' }) : void abilities.openAccessibility())}>
            {missing === 'switch' ? 'Switch it on' : 'Open Android’s settings'}
          </button>
        </p>
      )}
      {info && !cannot && (
        <div className="rm-start">
          <button className="btn primary big block" disabled={!online || !chosen || starting} onClick={() => void start()}>
            {starting ? <LoaderCircle size={18} className="spin" /> : <Play size={18} />} Start
          </button>
        </div>
      )}
      {choosing && info && (
        <Sheet title="What may it use?" onClose={() => setChoosing(false)} extra={<IconAgain disabled={!online} onAgain={onAgain} />}>
          {(close) => (
            <div className="mlist rm-list" role="radiogroup" aria-label="What may it use?">
              {choices.map((c) => {
                const picks = c === chosen
                return (
                  <button
                    key={keyOf(c)}
                    role="radio"
                    aria-checked={picks}
                    className={`opt${picks ? ' on' : ''}`}
                    onClick={() => {
                      buzz(5)
                      setPicked(keyOf(c))
                      setError('')
                      setMissing(null)
                      close()
                    }}
                  >
                    <span className="box">{picks && <Check size={14} />}</span>
                    <span>
                      <span className="nm">{nameOf(c)}</span>
                      <div className="ds">{c.kind === 'screen' ? 'It sees the main screen and opens programs' : c.kind === 'phone' ? 'It taps, writes and opens apps here' : c.kind === 'window' ? c.app : 'Also windows that it opens later'}</div>
                    </span>
                  </button>
                )
              })}
              {!choices.length && <div className="empty">No window is open there.</div>}
            </div>
          )}
        </Sheet>
      )}
    </div>
  )
}

const IconAgain = ({ disabled, onAgain }: { disabled: boolean; onAgain: () => void }) => (
  <button className="iconbtn" aria-label="Look again at what is open" disabled={disabled} onClick={onAgain}>
    <RefreshCw size={17} />
  </button>
)

function Sheet({ title, extra, onClose, children }: { title: string; extra: ReactNode; onClose: () => void; children: (close: () => void) => ReactNode }) {
  const [leaving, setLeaving] = useState(false)
  const close = () => {
    setLeaving(true)
    setTimeout(onClose, 200)
  }
  return createPortal(
    <div className={`card-layer${leaving ? ' out' : ''}`}>
      <div className="scrim" onClick={close} />
      <div className="sheet tall" role="dialog" aria-label={title}>
        <div className="handle" />
        <div className="rm-head">
          <h1 className="h-l">{title}</h1>
          {extra}
        </div>
        {children(close)}
      </div>
    </div>,
    document.querySelector('.app') ?? document.body
  )
}

/**
 * The files that go with the next thing they ask for. The computer keeps the list, because what is said takes them along as well as what is written; when
 * it has given them to the assistant they are gone from here too.
 */
function useRemoteFiles(now: PhoneRemote, online: boolean, onError: (why: string) => void) {
  const link = useApp((s) => s.link)
  const att = useAttachments()
  const told = useRef('')
  const there = useRef(false)
  const ids = att.ids.join(' ')
  const give = useCallback(async () => {
    if (!link || !online || ids === told.current) return
    const before = told.current
    told.current = ids
    there.current = false
    try {
      await link.call('phone.remoteFiles', ids ? ids.split(' ') : [])
    } catch (err) {
      if (told.current === ids) told.current = before
      throw err
    }
  }, [link, online, ids])
  useEffect(() => void give().catch((err: unknown) => onError(message(err))), [give, onError])
  const { files } = now
  // Left there by this app before it was closed: not to be seen here, so they do not go along.
  useEffect(() => {
    if (files?.length && !told.current) link?.call('phone.remoteFiles', []).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!told.current || !files) return
    const has = told.current.split(' ').every((id) => files.some((f) => f.id === id))
    if (has) there.current = true
    else if (there.current && !files.length) {
      there.current = false
      told.current = ''
      att.clear()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files])
  return { ...att, can: !!files, give }
}

/** What an assistant is busy with: who it is, what it does now, and for how long. `said`: what is written large already. */
function Task({ task, said }: { task: NonNullable<PhoneRemote['task']>; said: string }) {
  // The computer says for how long already, and from there this phone's own clock goes on.
  const began = useRef({ wish: '', at: 0 })
  if (began.current.wish !== task.wish || Math.abs(Date.now() - task.ms - began.current.at) > 3_000) began.current = { wish: task.wish, at: Date.now() - task.ms }
  const [, setTick] = useState(0)
  const over = !!task.over
  useEffect(() => {
    if (over) return
    const t = setInterval(() => setTick((n) => n + 1), 500)
    return () => clearInterval(t)
  }, [over])
  const s = Math.max(0, Math.round((Date.now() - began.current.at) / 1000))
  return (
    <div className={`rm-task${over ? ' over' : ''}`} role="status" aria-label="A big task">
      {over ? task.over === 'done' && <Check size={16} strokeWidth={3} className="ok" /> : <span className="ring" aria-hidden="true" />}
      <b>{task.by}</b>
      <span className="doing" dir="auto">
        {!over && task.doing === said ? VOICE_TEXT.taskWorks : task.doing}
      </span>
      <span className="time">
        {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
      </span>
    </div>
  )
}

/** This phone is controlled from itself: all of it is on the bar over the apps, and here is only how it goes. */
function OnThisPhone({ now, onStop }: { now: PhoneRemote; onStop: () => void }) {
  const says = useApp((s) => s.says)
  const said = now.state ? describeVoice(now.state) : null
  const working = now.state?.kind === 'working'
  return (
    <div className="rm">
      <div className="voice-sky" />
      <div className="rm-says" aria-live="polite" style={{ flex: 1, justifyContent: 'center' }}>
        <StarView size={148} mood={says ? 'talking' : moodOf(now.state)} />
        {said?.heard && (
          <div className="rm-heard" dir="auto">
            {said.heard}
          </div>
        )}
        <div className="rm-line" dir="auto">
          {working ? <Shimmer>{said?.line ?? ''}</Shimmer> : said?.line || 'Go to any app. The bar with Talk, Write and Stop comes along.'}
        </div>
        <div className="rm-acts">
          <VoiceSwitch />
          <button className="btn sm danger" onClick={onStop}>
            <Square size={13} fill="currentColor" /> Stop
          </button>
        </div>
      </div>
    </div>
  )
}

/** While it is on: the picture, how it goes, the question that waits, and the field. */
function Running({ now, watch, asked, online, onStop }: { now: PhoneRemote; watch: boolean; /** It is known whether this phone may watch. */ asked: boolean; online: boolean; onStop: () => void }) {
  const link = useApp((s) => s.link)
  const openChat = useApp((s) => s.openChat)
  const chat = useApp((s) => (now.sessionId && s.sessions[now.sessionId] ? now.sessionId : null))
  const big = useApp((s) => s.screenBig)
  const says = useApp((s) => s.says)
  const [picture, setPicture] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const area = useComposerArea(text)
  const att = useRemoteFiles(now, online, setError)
  const { state, question = null, most = VOICE_LIMITS.maxWritten, talk: hears = false } = now
  const star = useRef<Star | null>(null)
  const talking = useTalking(question?.id ?? null, hears)
  const { state: voice, levels } = talking
  const talks = voice.kind === 'on'
  useEffect(() => levels((level) => star.current?.hear(level)), [levels])
  const said = state ? describeVoice(state) : null
  const working = state?.kind === 'working' || state?.kind === 'listening'
  /** What they are saying, as far as it was understood. */
  const heard = !talks ? said?.heard : state?.kind === 'asking' && state.says === 'now' ? state.heard : ''
  const line = question && !talks ? '' : talks ? (state?.kind === 'listening' && state.heard) || VOICE_TEXT.listening : said?.line || (now.whole ? VOICE_TEXT.whole : VOICE_TEXT.example)
  const { tip = '', why = '' } = voice.kind === 'off' ? voice : {}
  const wrong = why || error
  // A sentence that got no answer comes back, as it does on the computer's bar.
  const lost = state?.kind === 'note' ? state.again : undefined
  useEffect(() => {
    if (lost) setText((t) => t || lost)
  }, [lost])

  const call = async (method: PhoneMethod, ...params: unknown[]): Promise<boolean> => {
    if (!link || sending) return false
    setSending(true)
    setError('')
    try {
      await link.call(method, ...params)
      return true
    } catch (err) {
      setError(message(err))
      return false
    } finally {
      setSending(false)
    }
  }
  const send = async () => {
    const words = text.trim()
    if (!words || !online || att.sending) return
    buzz(6)
    talking.drop()
    // Only with its files, if there are any.
    try {
      await att.give()
    } catch (err) {
      return setError(message(err))
    }
    // With the question that is on this screen now: the answer to it must not count for another one.
    if (await call('phone.remoteSay', words, question?.id ?? null)) setText('')
  }
  const answer = (q: VoiceQuestion, a: PhoneRemoteAnswer) => {
    buzz(12)
    talking.drop()
    void call('phone.remoteAnswer', q.id, a)
  }
  const until = now.until ? now.until - computerNow() : 0
  const goOn = state?.kind === 'paused' && state.go === 'continue' && (
    <button className="btn primary" disabled={!online || sending} onClick={() => void call('phone.remoteResume')}>
      <Play size={16} /> Continue
    </button>
  )
  const button = hears && <TalkButton talking={talking} label={!question ? 'Hold to talk' : question.options ? 'Hold and say which one' : 'Hold and say yes or no'} disabled={!online || sending || att.sending} />
  const ask = question && <Asked key={question.id} question={question} blind={!picture} disabled={!online || sending} onAnswer={(a) => answer(question, a)} />
  /** Back to this screen with the keyboard open: there is no room for both on the whole screen. */
  const writeHere = () => {
    useApp.setState({ screenBig: false })
    area.current?.focus()
  }

  return (
    <div className="rm">
      <div className="voice-sky" />
      {watch && online ? (
        <div className="rm-pic">
          <LiveScreen
            onLive={setPicture}
            over={{
              keep: !!question || !!goOn || talks,
              top: (
                <>
                  <VoiceSwitch />
                  <button className="btn sm danger" onClick={onStop}>
                    <Square size={13} fill="currentColor" /> Stop
                  </button>
                </>
              ),
              bottom: (
                <>
                  {now.task && <Task task={now.task} said={line} />}
                  {(wrong || tip || line) && (
                    <div className="live-says" role={wrong ? 'alert' : undefined} dir="auto">
                      {wrong || tip || line}
                    </div>
                  )}
                  {/* A row of its own, at the bottom: what is said above it never moves the button from under the finger. */}
                  <div className="live-row">
                    {ask || (
                      <>
                        {goOn}
                        <button className="btn tonal" onClick={writeHere}>
                          <Keyboard size={16} /> Write
                        </button>
                      </>
                    )}
                    {button}
                  </div>
                </>
              )
            }}
          />
        </div>
      ) : (
        asked && online && <div className="rm-nopic">No picture now. Celeste still does what you say. To see the screen here, open Settings, Phone in Celeste on the computer and switch on “Show my screen on it”.</div>
      )}
      <div className="rm-where">
        <span>{now.whole ? 'Whole computer' : now.where}</span>
        {until > 0 && <span>· {until > DESKTOP_SLIDER.max * 60_000 + 60_000 ? 'until you stop it' : `until ${new Date(Date.now() + until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}</span>}
      </div>
      {!big && now.task && <Task task={now.task} said={line} />}
      <div className="rm-says" aria-live="polite">
        <StarView size={watch && online ? (question ? 52 : 72) : question ? 88 : 148} mood={talks || (text && !working && !question) ? 'listening' : says ? 'talking' : moodOf(state)} onStar={(s) => void (star.current = s)} />
        {heard && (
          <div className="rm-heard" dir="auto">
            {heard}
          </div>
        )}
        {line && (
          <div className="rm-line" key={talks ? 'talks' : line} dir="auto">
            {working && !talks ? <Shimmer>{line}</Shimmer> : line}
          </div>
        )}
        <div className="rm-acts">
          {!big && goOn}
          {chat && state?.kind !== 'asking' && (
            <button className={`btn sm ${state?.kind === 'paused' && state.go === 'show' ? 'primary' : 'tonal'}`} onClick={() => void openChat(chat)}>
              <MessageSquare size={15} /> Open the session
            </button>
          )}
        </div>
      </div>
      {!big && ask}
      {(wrong || tip) && (
        <p className={`rm-error${wrong ? '' : ' tip'}`} role={wrong ? 'alert' : 'status'}>
          {wrong || tip}
          {talking.refused && (
            <button className="btn text sm" onClick={() => void abilities.openAppInfo()}>
              Open Android’s settings
            </button>
          )}
        </p>
      )}
      <div className="composer-wrap" style={online ? undefined : { opacity: 0.5, pointerEvents: 'none' }}>
        {!big && button}
        <Chips files={att.files} context={[]} onRemoveFile={att.remove} onRemoveContext={() => undefined} />
        <div className="composer">
          {att.can && <AddButton onPick={att.add} />}
          <textarea
            ref={area}
            dir="auto"
            rows={1}
            enterKeyHint="send"
            aria-label="What should it do?"
            maxLength={most}
            disabled={!online}
            placeholder={question ? (question.options ? 'Or write your own answer' : 'Yes, no, or something else') : working ? VOICE_TEXT.more : state?.kind === 'ready' ? 'Write it here' : VOICE_TEXT.next}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={att.can ? (e) => pastedFiles(e, att.add) : undefined}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void send()
            }}
          />
          <button className={`sendbtn${text.trim() ? ' ready' : ''}`} aria-label="Send" disabled={!text.trim() || sending || att.sending || !online} onClick={() => void send()}>
            {sending || att.sending ? <LoaderCircle size={20} className="spin" /> : <ArrowUp size={20} />}
          </button>
        </div>
      </div>
    </div>
  )
}

/** A press this soon after a question came up was meant for the one before it, which was in the same place. */
const HASTY_MS = 500

function Asked({ question, blind, disabled, onAnswer }: { question: VoiceQuestion; blind: boolean; disabled: boolean; onAnswer: (a: PhoneRemoteAnswer) => void }) {
  const [read, setRead] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setRead(true), HASTY_MS)
    return () => clearTimeout(t)
  }, [])
  const off = disabled || !read
  return (
    <div className="approval pending rm-ask" role="group" aria-label="It asks you">
      <div className="q" dir="auto">
        {question.text}
      </div>
      {blind && <div className="blind">You cannot see the screen now.</div>}
      {question.options ? (
        <div className="choices">
          {question.options.map((o) => (
            <button key={o} className="opt" disabled={off} onClick={() => onAnswer({ words: o })}>
              <span dir="auto">{o}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="acts">
          <button className="btn tonal" disabled={off} onClick={() => onAnswer({ yes: false })}>
            No
          </button>
          <button className="btn primary" disabled={off} onClick={() => onAnswer({ yes: true })}>
            Yes
          </button>
        </div>
      )}
    </div>
  )
}
