import type { SessionMode } from '@shared/agent'
import { useSessions } from '@/stores/sessions'
import { chatsOf, useUi } from '@/stores/ui'

/** The chat a picture in an answer belongs to, as far as the window knows: the one that is open. Null in a window with none (the workflows and voice screens). */
export function chatNow(): { id: string; mode: SessionMode } | null {
  const mode = chatsOf(useUi.getState().mode)
  if (!mode) return null
  const id = useSessions.getState().active[mode]
  return id ? { id, mode } : null
}

/** Whether the open chat is still working, so a block that has not been closed yet may still be arriving. */
export function useChatWorking(): boolean {
  return useSessions((s) => {
    const mode = chatsOf(useUi.getState().mode)
    if (!mode) return false
    const id = s.active[mode]
    return !!id && s.sessions[id]?.status !== 'idle'
  })
}

export { useThemeName } from '@/lib/theme-name'

/** The value of one of the theme's colours: the same function the phone uses (colors.ts). */
export { themeColor } from './colors'
