import { useEffect, useState } from 'react'
import { Check } from 'lucide-react'
import { VOICE_TEXT, type VoiceTask } from '@shared/voice'
import { cn } from '@/lib/cn'

/** What an assistant is busy with: who it is, what it does now, and for how long. The same stands over the bar on the screen. `said`: what is written large already. */
export function TaskChip({ task, said }: { task: VoiceTask; said: string }) {
  const [now, setNow] = useState(() => Date.now())
  const over = !!task.over
  useEffect(() => {
    if (over) return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [over])
  const s = Math.max(0, Math.round((now - task.since) / 1000))
  return (
    <div role="status" aria-label="A big task" title={task.wish} className="voice-task mt-5 flex h-10 w-[min(480px,100%)] items-center gap-2.5 rounded-full px-4 text-[13.5px]" data-over={task.over}>
      {over ? task.over === 'done' && <Check className="h-4 w-4 shrink-0 text-success" strokeWidth={3} /> : <span className="voice-task-ring" aria-hidden="true" />}
      <span className="max-w-[140px] shrink-0 truncate font-medium text-ink">{task.by}</span>
      <span dir="auto" className={cn('min-w-0 flex-1 truncate text-left', over ? 'text-ink' : 'text-ink-muted')}>
        {!over && task.doing === said ? VOICE_TEXT.taskWorks : task.doing}
      </span>
      <span className="shrink-0 text-[12.5px] text-ink-faint tabular-nums">
        {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
      </span>
    </div>
  )
}
