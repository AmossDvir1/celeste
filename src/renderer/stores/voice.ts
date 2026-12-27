import { create } from 'zustand'
import type { CorePush } from '@shared/api'
import type { VoiceHow, VoiceNow, VoiceTalk } from '@shared/voice'
import { core } from '@/api'
import { useSettings } from './settings'
import { useVendors } from './vendors'

/** What a request may use: everything on the main screen, one window, all windows of a program, or a paired phone instead of this computer. */
export type VoiceWhere = { kind: 'screen' } | { kind: 'phone'; phoneId: string; name: string } | { kind: 'window' | 'app'; windowId: number; title: string; app: string }

/**
 * Asking the computer to do something (docs/plans/VOICE_CONTROL_PLAN.md). Core does it, and the star's bar on the screen shows how it goes. This holds what
 * is being asked for, on the voice screen and in the dialog that a chat's star opens, and what goes on now.
 */
interface VoiceStore {
  now: VoiceNow
  text: string
  where: VoiceWhere
  /** Null: the usual time for what is asked. */
  minutes: number | null
  /** The chat whose star was pressed. */
  chat: string | null
  /** Where that star was on the screen, so the big one can come from there. */
  from: { x: number; y: number; width: number } | null
  setText: (text: string) => void
  setWhere: (where: VoiceWhere) => void
  setMinutes: (minutes: number | null) => void
  setChat: (chat: string | null) => void
  setFrom: (from: VoiceStore['from']) => void
  load: () => Promise<void>
  stop: () => void
  /** How they talk to it from now on. Core remembers it, and the bar follows at once. */
  talk: (patch: Partial<VoiceTalk>) => void
  applyPush: (push: CorePush) => void
}

export const useVoice = create<VoiceStore>()((set) => ({
  now: { on: false, state: null, sessionId: null },
  text: '',
  where: { kind: 'screen' },
  minutes: null,
  chat: null,
  from: null,
  setText: (text) => set({ text }),
  setWhere: (where) => set({ where }),
  setMinutes: (minutes) => set({ minutes }),
  setChat: (chat) => set({ chat }),
  setFrom: (from) => set({ from }),
  // A window that was closed to the tray and opened again starts from what is so now.
  load: () =>
    core.call('voice.now').then(
      (now) => set({ now }),
      () => undefined
    ),
  stop: () => void core.call('voice.stop').catch(() => undefined),
  talk: (patch) => void core.call('voice.talk', patch).catch(() => undefined),
  applyPush: (push) => {
    if (push.type === 'voice') set({ now: push.now })
  }
}))

/** Whether there is somebody to talk to: Google hears and speaks, and that needs a key of its own. */
export const useCanTalk = (): boolean => useVendors((s) => s.vendors.gemini.status === 'connected' && s.vendors.gemini.method === 'key')

/** How the person talks to it now. Without anybody to talk to, they write. */
export function useHow(): VoiceHow {
  const how = useSettings((s) => s.voiceHow)
  return useCanTalk() ? how : 'write'
}
