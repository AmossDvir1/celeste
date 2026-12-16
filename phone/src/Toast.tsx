import { useRef } from 'react'
import { Info } from 'lucide-react'
import { useApp, type ToastNote } from './store'

/** A short note at the bottom. It goes by itself, or is swiped away: to a side, or down. */
export function Toast({ toast }: { toast: ToastNote }) {
  const el = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; at: number; dx: number; dy: number; on: boolean } | null>(null)

  const place = (dx: number, dy: number) => {
    if (!el.current) return
    el.current.style.transform = `translate(${dx}px, ${dy}px)`
    el.current.style.opacity = String(Math.max(0, 1 - Math.abs(dx) / 260 - dy / 120))
  }
  const hide = () => useApp.setState((s) => (s.toast?.at === toast.at ? { toast: null } : s))

  const onDown = (e: React.PointerEvent) => {
    if (!drag.current) drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now(), dx: 0, dy: 0, on: false }
  }
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId || !el.current) return
    const dx = e.clientX - d.x
    const dy = Math.max(0, e.clientY - d.y)
    if (!d.on) {
      if (Math.max(Math.abs(dx), dy) < 8) return
      // Only now: a press on the button inside stays a press.
      d.on = true
      el.current.setPointerCapture(e.pointerId)
      el.current.style.animation = 'none'
      el.current.style.transition = 'none'
    }
    const side = Math.abs(dx) >= dy
    d.dx = side ? dx : 0
    d.dy = side ? 0 : dy
    place(d.dx, d.dy)
  }
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (!d.on || !el.current) return
    const speed = Math.max(Math.abs(d.dx), d.dy) / Math.max(1, performance.now() - d.at)
    const gone = e.type !== 'pointercancel' && (Math.abs(d.dx) > 80 || d.dy > 36 || (speed > 0.5 && Math.max(Math.abs(d.dx), d.dy) > 24))
    el.current.style.transition = 'transform .22s var(--ease), opacity .22s var(--ease)'
    if (!gone) return place(0, 0)
    if (d.dx) place(Math.sign(d.dx) * 420, 0)
    else place(0, 120)
    setTimeout(hide, 200)
  }

  return (
    <div ref={el} className="toast" role="status" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <Info size={18} />
      <span>{toast.text}</span>
      {toast.action && (
        <button className="toast-act" onClick={toast.action.run}>
          {toast.action.label}
        </button>
      )}
    </div>
  )
}
