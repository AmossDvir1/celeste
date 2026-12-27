import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppWindow, ArrowUp, ChevronDown, Clock, Keyboard, Mic, Monitor, Paperclip, Smartphone } from 'lucide-react'
import type { AttachmentInfo } from '@shared/agent'
import { DESKTOP_SLIDER, describeDuration } from '@shared/desktop'
import { VOICE_LIMITS, VOICE_TEXT, windowChoices, type VoiceHow } from '@shared/voice'
import { core } from '@/api'
import { Menu } from '@/components/menu'
import { AttachmentStrip, saveFiles, useAttachments, type AttachmentsApi } from '@/features/chat/attachments'
import { ModelControls } from '@/features/chat/controls'
import { cn } from '@/lib/cn'
import { VENDORS } from '@/lib/vendors'
import { lookupModel, useModels } from '@/stores/models'
import { useSessions } from '@/stores/sessions'
import { useSettings } from '@/stores/settings'
import { useUi } from '@/stores/ui'
import { connectedVendors, useVendors } from '@/stores/vendors'
import { useCanTalk, useHow, useVoice, type VoiceWhere } from '@/stores/voice'

type Window = { id: number; title: string; app: string }

/** The times that can be chosen, in minutes. The last one is "until I stop it". */
const TIMES = [5, 15, 30, VOICE_LIMITS.jobMinutes, DESKTOP_SLIDER.max, DESKTOP_SLIDER.until]
const timeName = (minutes: number) => (minutes >= DESKTOP_SLIDER.until ? 'Until I stop it' : `For ${describeDuration(minutes * 60_000)}`)

function Chip({ icon, children, ...rest }: { icon: ReactNode; children: ReactNode } & React.ComponentPropsWithRef<'button'>) {
  return (
    <button type="button" {...rest} className="voice-chip flex h-9 max-w-[300px] min-w-0 items-center gap-2 rounded-full px-3.5 text-[13.5px] text-ink-soft">
      {icon}
      <span className="truncate">{children}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
    </button>
  )
}

/** What it may use. The windows are read each time the menu opens, and so are the phones, unless an assistant is to do it. */
function WhereChip({ withPhones }: { withPhones: boolean }) {
  const where = useVoice((s) => s.where)
  const setWhere = useVoice((s) => s.setWhere)
  const [windows, setWindows] = useState<Window[] | null>(null)
  const [phones, setPhones] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')
  const read = () => {
    setError('')
    if (withPhones) core.call('voice.phones').then(setPhones, () => setPhones([]))
    core.call('voice.windows').then(setWindows, (err: unknown) => {
      setWindows([])
      setError(err instanceof Error ? err.message : 'The open windows could not be read.')
    })
  }
  const keyOf = (w: VoiceWhere) => (w.kind === 'screen' ? 'screen' : w.kind === 'phone' ? `phone:${w.phoneId}` : w.kind === 'window' ? `window:${w.windowId}` : `app:${w.app}`)
  const options = windowChoices(windows ?? [])
  const theirs = phones.map((p) => ({ kind: 'phone' as const, phoneId: p.id, name: p.name }))
  const pick = (key: string) => setWhere([...options, ...theirs].find((o) => keyOf(o) === key) ?? { kind: 'screen' })
  const name = where.kind === 'screen' ? 'Whole computer' : where.kind === 'phone' ? where.name : where.kind === 'window' ? `Only ${where.title || where.app}` : `Only ${where.app}`
  return (
    <Menu.Root onOpenChange={(open) => open && read()}>
      <Menu.Trigger asChild>
        <Chip icon={where.kind === 'screen' ? <Monitor className="h-4 w-4 shrink-0" /> : where.kind === 'phone' ? <Smartphone className="h-4 w-4 shrink-0" /> : <AppWindow className="h-4 w-4 shrink-0" />} aria-label={`What it may use: ${name}`}>
          {name}
        </Chip>
      </Menu.Trigger>
      <Menu.Content className="w-[340px]">
        <Menu.RadioGroup value={keyOf(where)} onValueChange={pick}>
          <Menu.RadioItem value="screen" description="It sees your main screen, opens programs and uses what it needs.">
            Whole computer
          </Menu.RadioItem>
          <Menu.Label>Only one window or program</Menu.Label>
          {options.map((o) => (
            <Menu.RadioItem key={keyOf(o)} value={keyOf(o)} description={o.kind === 'window' ? o.app : 'Also windows that it opens later'}>
              <span className="line-clamp-1 break-all">{o.kind === 'window' ? o.title : `All windows of ${o.app}`}</span>
            </Menu.RadioItem>
          ))}
          {!options.length && <div className="px-2.5 py-1.5 text-[13px] text-ink-faint">{error || (windows ? 'No window is open.' : 'Looking for windows…')}</div>}
          {theirs.length > 0 && <Menu.Label>Your phone instead</Menu.Label>}
          {theirs.map((p) => (
            <Menu.RadioItem key={keyOf(p)} value={keyOf(p)} description="It asks you there first. Then tell it here what to do.">
              <span className="line-clamp-1 break-all">{p.name}</span>
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Root>
  )
}

function TimeChip({ minutes }: { minutes: number }) {
  const setMinutes = useVoice((s) => s.setMinutes)
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Chip icon={<Clock className="h-4 w-4 shrink-0" />} aria-label={`How long: ${timeName(minutes)}`}>
          {timeName(minutes)}
        </Chip>
      </Menu.Trigger>
      <Menu.Content className="w-[220px]">
        <Menu.Label>It stops by itself after</Menu.Label>
        <Menu.RadioGroup value={String(minutes)} onValueChange={(v) => setMinutes(Number(v))}>
          {[...new Set([...TIMES, minutes])]
            .sort((a, b) => a - b)
            .map((m) => (
              <Menu.RadioItem key={m} value={String(m)}>
                {m >= DESKTOP_SLIDER.until ? 'Until I stop it' : describeDuration(m * 60_000)}
              </Menu.RadioItem>
            ))}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Root>
  )
}

const HOWS: { how: VoiceHow; about: string }[] = [
  { how: 'free', about: 'It listens all the time and hears when you talk.' },
  { how: 'press', about: 'It listens only while you hold a key, or after a press on its bar.' },
  { how: 'write', about: 'The microphone stays closed.' }
]

/** How they talk to it. It counts at once, also while something is being done. */
export function TalkChip() {
  const how = useHow()
  const can = useCanTalk()
  const aloud = useSettings((s) => s.voiceAloud)
  const talk = useVoice((s) => s.talk)
  const openSettings = useUi((s) => s.openSettings)
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Chip icon={how === 'write' ? <Keyboard className="h-4 w-4 shrink-0" /> : <Mic className="h-4 w-4 shrink-0" />} aria-label={`How you talk to it: ${VOICE_TEXT.how[how]}`}>
          {VOICE_TEXT.how[how]}
        </Chip>
      </Menu.Trigger>
      <Menu.Content className="w-[300px]">
        <Menu.RadioGroup value={how} onValueChange={(v) => talk({ how: v as VoiceHow })}>
          {HOWS.map((h) => (
            <Menu.RadioItem key={h.how} value={h.how} description={h.about} disabled={!can && h.how !== 'write'}>
              {VOICE_TEXT.how[h.how]}
            </Menu.RadioItem>
          ))}
        </Menu.RadioGroup>
        <Menu.Separator />
        {can ? (
          <Menu.CheckItem checked={aloud} disabled={how === 'write'} onCheckedChange={(on) => talk({ aloud: on === true })}>
            It answers aloud
          </Menu.CheckItem>
        ) : (
          <Menu.Item onSelect={() => openSettings('vendors')} className="items-start">
            <span className="flex flex-col">
              <span>Connect Gemini to talk…</span>
              <span className="text-[11.5px] leading-snug text-ink-faint">It hears you and answers. For that it needs a key from Google AI Studio, which can be free.</span>
            </span>
          </Menu.Item>
        )}
      </Menu.Content>
    </Menu.Root>
  )
}

/** The files that go with what they ask for. */
export interface VoiceFiles {
  /** They cannot go where it works now. */
  none?: boolean
  items: AttachmentInfo[]
  notice: string | null
  add: (files: FileList | File[]) => Promise<void>
  remove: (id: string) => void
}

const NONE: AttachmentInfo[] = []

/** While it is on, Core has them: they go along with the next thing that is said as well as with what is written, and are gone from here then. */
export function useLiveFiles(): VoiceFiles {
  const none = useVoice((s) => !!s.now.phone)
  const items = useVoice((s) => s.now.files ?? NONE)
  const [notice, setNotice] = useState<string | null>(null)
  const give = useCallback((files: AttachmentInfo[]) => core.call('voice.files', files).then(() => true, (err: unknown) => (setNotice(err instanceof Error ? err.message : 'That file could not be attached.'), false)), [])
  const add = useCallback(
    async (input: FileList | File[]) => {
      if (!input.length || none) return
      const { saved, notice: left } = await saveFiles(input, useVoice.getState().now.files?.length ?? 0)
      setNotice(left)
      if (saved.length && !(await give([...(useVoice.getState().now.files ?? []), ...saved]))) for (const f of saved) void core.call('attachments.discard', f.id).catch(() => undefined)
    },
    [give, none]
  )
  const remove = useCallback(
    (id: string) => void give((useVoice.getState().now.files ?? []).filter((f) => f.id !== id)).then((gone) => {
        if (gone) void core.call('attachments.discard', id).catch(() => undefined)
      }),
    [give]
  )
  return { items, notice, add, remove, none }
}

/** The field, the files that go along, and its round button. Enter presses that. */
function Field({ text, onText, label, placeholder, most, ready, button, onGo, files }: { text: string; onText: (text: string) => void; label: string; placeholder: string; most: number; ready: boolean; button: { label: string; icon: ReactNode }; onGo: () => void; files: VoiceFiles }) {
  const area = useRef<HTMLTextAreaElement>(null)
  const pick = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`
  }, [text])
  useEffect(() => area.current?.focus(), [])
  return (
    <div className="voice-field w-full rounded-[29px] py-[6px] pr-[7px] pl-[7px]">
      <AttachmentStrip items={files.items} onRemove={files.remove} className="px-2 pt-2 pb-1" />
      <div className="flex items-end gap-2">
        <button
          type="button"
          hidden={files.none}
          aria-label="Attach files"
          title="Attach files: they go with the next thing you ask for"
          onClick={() => pick.current?.click()}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-muted transition-colors hover:bg-hover hover:text-ink"
        >
          <Paperclip className="h-5 w-5" />
        </button>
        <input
          ref={pick}
          type="file"
          multiple
          hidden
          aria-label="Files to attach"
          onChange={(e) => {
            if (e.target.files?.length) void files.add(Array.from(e.target.files))
            e.target.value = ''
          }}
        />
        <textarea
          ref={area}
          dir="auto"
          rows={1}
          value={text}
          maxLength={most}
          aria-label={label}
          placeholder={placeholder}
          onChange={(e) => onText(e.target.value)}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files)
            if (!pasted.length) return
            e.preventDefault()
            void files.add(pasted)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
            e.preventDefault()
            if (ready) onGo()
          }}
          className={cn('selectable my-[9px] block min-h-[26px] flex-1 resize-none bg-transparent text-[16px] leading-[26px] text-ink outline-none placeholder:text-ink-faint', files.none && 'pl-3.5')}
        />
        <button
          type="button"
          aria-label={button.label}
          title={`${button.label} (Enter)`}
          disabled={!ready}
          onClick={onGo}
          className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-full transition-colors', ready ? 'bg-accent-fill text-accent-ink hover:brightness-110' : 'cursor-default bg-send text-send-ink')}
        >
          {button.icon}
        </button>
      </div>
      {files.notice && (
        <p role="status" className="px-4 pb-2 text-[12.5px] text-warning">
          {files.notice}
        </p>
      )}
    </div>
  )
}

/** While it is on: something more, a change, or the next wish. The bar on the screen has the same field, and what is said counts as well. */
export function SayMore({ files }: { files: VoiceFiles }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const busy = useVoice((s) => s.now.state?.kind === 'working')
  const send = () => {
    setError('')
    core.call('voice.say', text.trim()).then(
      () => setText(''),
      (err: unknown) => setError(err instanceof Error ? err.message : 'That did not work.')
    )
  }
  return (
    <div className="flex w-full flex-col items-center">
      <Field files={files} text={text} onText={setText} label="Say something to it" placeholder={busy ? VOICE_TEXT.more : VOICE_TEXT.next} most={VOICE_LIMITS.maxTask} ready={text.trim().length > 0} button={{ label: 'Send', icon: <ArrowUp className="h-5 w-5" /> }} onGo={send} />
      <div className="mt-3.5 flex justify-center">
        <TalkChip />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-center text-[13px] text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** A line with one button, for what has to be so before anything can begin. */
function Needs({ text, button, onPress }: { text: string; button: string; onPress: () => void }) {
  return (
    <div role="status" className="flex items-center gap-3 rounded-2xl bg-accent-soft px-4 py-3 text-[14px] text-accent-text">
      <span className="flex-1">{text}</span>
      <button type="button" onClick={onPress} className="shrink-0 rounded-full bg-accent-fill px-4 py-2 text-[13.5px] font-medium text-accent-ink hover:brightness-110">
        {button}
      </button>
    </div>
  )
}

/**
 * Where a person says what they want done, with what it may use and for how long. Enter starts it. When it can be talked to, it can also start with an
 * empty field: then they say it. On the voice screen it gets a session of its own; with `sessionId`, the assistant of that chat does it, with all that
 * was said there.
 */
export function VoicePanel({ sessionId, onStarted, onTyping, files: given }: { sessionId?: string; onStarted?: () => void; onTyping?: (on: boolean) => void; files?: AttachmentsApi }) {
  const { text, setText, where: picked, now, stop } = useVoice()
  const chosen = useVoice((s) => s.minutes)
  const allowed = useSettings((s) => s.desktopControl)
  const setSettings = useSettings((s) => s.set)
  const vendors = useVendors((s) => s.vendors)
  const canTalk = useCanTalk()
  const how = useHow()
  const openSettings = useUi((s) => s.openSettings)
  const draft = useUi((s) => s.draft)
  const setDraft = useUi((s) => s.setDraft)
  const session = useSessions((s) => (sessionId ? s.sessions[sessionId] : undefined))
  const byId = useModels((s) => s.byId)
  const model = session ? lookupModel(byId, session.model, session.vendor) : lookupModel(byId, draft.model)
  // The assistant of a chat works at the computer, and so does everybody without a Gemini key.
  const where: VoiceWhere = picked.kind === 'phone' && (sessionId || !canTalk) ? { kind: 'screen' } : picked
  const phone = where.kind === 'phone' ? where : null
  const [starting, setStarting] = useState(false)
  const kept = useAttachments('voice')
  const files: AttachmentsApi & { none?: boolean } = phone ? { ...(given ?? kept), items: NONE, none: true } : (given ?? kept)
  const [error, setError] = useState('')

  const noVendor = connectedVendors(vendors).length === 0
  // In one window, and with a Gemini key: the quick way, by names and without pictures. It passes on what is too big for it. A file is for an assistant.
  const quick = !sessionId && where.kind !== 'screen' && canTalk && !files.items.length
  // Everywhere else with that key: quick things the same way, and an assistant does the big ones beside them.
  const both = canTalk && !quick && !phone
  const blind = !quick && !phone && model?.images === false
  const minutes = phone ? VOICE_LIMITS.phoneMinutes : chosen ?? (quick ? DESKTOP_SLIDER.value : VOICE_LIMITS.jobMinutes)
  /** A vendor's own choice is called "Default", which says nothing without the vendor. */
  const helperName = model && (/^(default|auto)\b/i.test(model.label) ? VENDORS[model.vendor].name : model.label)
  const written = text.trim().length > 0
  const ready = (written || how !== 'write') && !starting && allowed && !noVendor && !blind
  // While something is being done it is told there what to change. Once it only waits for the next wish, a new beginning takes its place.
  const busy = now.on && now.state?.kind !== 'done' && now.state?.kind !== 'note' && now.state?.kind !== 'ready'

  const start = async () => {
    if (!ready || busy || (!model && !phone)) return
    setStarting(true)
    setError('')
    try {
      // An assistant that only plans could not do anything, so it asks before each step instead.
      const helper = model && { vendor: model.vendor, model: model.id, effort: draft.effort, approval: draft.approval === 'plan' ? ('ask' as const) : draft.approval, label: helperName ?? model.label }
      await core.call('voice.begin', {
        text: text.trim(),
        ...(files.items.length ? { files: files.items } : {}),
        where: where.kind === 'screen' ? { kind: 'screen' } : where.kind === 'phone' ? { kind: 'phone', phoneId: where.phoneId } : { kind: where.kind, windowId: where.windowId },
        minutes,
        ...(both ? { quick: true } : {}),
        ...(sessionId ? { sessionId } : phone || !helper || model.images === false ? {} : { helper })
      })
      setText('')
      // Those that could not go to a phone stay for the next time.
      if (!phone) files.clear()
      onStarted?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
    } finally {
      setStarting(false)
    }
  }

  if (!allowed) {
    return (
      <Needs
        text="For this Celeste needs your mouse, your keyboard and a view of the screen. An assistant gets them only when you start it here or say yes in a chat, and Ctrl+Alt+Esc always stops it."
        button="Switch it on"
        onPress={() => setSettings({ desktopControl: true })}
      />
    )
  }
  if (noVendor) return <Needs text="Connect an AI vendor first: one of its models does the work." button="Connect…" onPress={() => openSettings('vendors')} />

  return (
    <div className="flex w-full flex-col items-center">
      <Field
        files={files}
        text={text}
        onText={(t) => {
          setText(t)
          onTyping?.(t.length > 0)
        }}
        label="What should I do?"
        placeholder={how === 'write' ? (now.state ? VOICE_TEXT.next : 'Write what you want done, big or small') : 'Start and say it, or write it here'}
        most={quick ? VOICE_LIMITS.maxWritten : VOICE_LIMITS.maxTask}
        ready={ready && !busy}
        button={written || how === 'write' ? { label: 'Start', icon: <ArrowUp className="h-5 w-5" /> } : { label: 'Start and talk', icon: <Mic className="h-5 w-5" /> }}
        onGo={() => void start()}
      />

      <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2">
        <WhereChip withPhones={!sessionId && canTalk} />
        {!phone && <TimeChip minutes={minutes} />}
        <TalkChip />
        {!session && !phone && (
          <div className="voice-model">
            <ModelControls prefs={draft} onPrefs={setDraft} />
          </div>
        )}
      </div>

      {phone && starting && (
        <p role="status" className="mt-3 flex items-center gap-2 text-[13.5px] text-accent-text">
          <Smartphone className="h-4 w-4 shrink-0" /> {VOICE_TEXT.phoneAsks(phone.name)}
          <button type="button" onClick={stop} className="rounded-full px-2 py-0.5 text-ink-muted underline-offset-2 hover:underline">
            Cancel
          </button>
        </p>
      )}
      {busy && <p className="mt-3 text-center text-[13px] text-ink-muted">I am still busy with something else. Stop that first, or tell me on my bar what to change.</p>}
      {blind && <p className="mt-3 text-center text-[13px] text-warning">{model?.label} cannot see pictures, so it could not see your screen. Choose another model.</p>}
      {error && (
        <p role="alert" className="mt-3 max-w-[560px] text-center text-[13px] text-danger">
          {error}
        </p>
      )}
      {phone && <p className="mt-3 max-w-[560px] text-center text-[12.5px] leading-relaxed text-balance text-ink-muted">{VOICE_TEXT.phoneConsent(how)}</p>}
      {model && !blind && !phone && (
        <p className="mt-3 max-w-[560px] text-center text-[12.5px] leading-relaxed text-balance text-ink-muted">
          {quick ? VOICE_TEXT.quickConsent(model.images === false ? null : (helperName ?? null), how) : both ? VOICE_TEXT.bothConsent(VENDORS[model.vendor].name, where.kind === 'screen', how) : VOICE_TEXT.jobConsent(VENDORS[model.vendor].name, where.kind === 'screen', how)}
        </p>
      )}
    </div>
  )
}
