import { useMemo } from 'react'
import { useSessions } from '@/stores/sessions'
import type { Session } from '@/stores/types'
import { MoonsStage } from './MoonsStage'

/** The stage above the composer in the window: the moons, the scene of what is happening, and the agents' talk. */
export function MoonsSky({ session, child, compact }: { session: Session; child: Session | undefined; compact?: boolean }) {
  const answer = useSessions((s) => s.respondApproval)
  const open = useSessions((s) => s.open)
  const actions = useMemo(() => ({ answer: (id: string, requestId: string, allow: boolean) => void answer(id, requestId, allow), open: (id: string) => void open(id) }), [answer, open])
  return <MoonsStage session={session} child={child} compact={compact} actions={actions} />
}
