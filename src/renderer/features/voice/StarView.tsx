import { useEffect, useRef } from 'react'
import { makeStar, STAR_SHADER, type Star, type StarMood } from '@shared/star'
import { cn } from '@/lib/cn'
import './voice.css'

/** The star (src/shared/star.ts). It is only for the eye: whatever holds it says in words what is going on. */
export function StarView({ size, mood, className, onStar }: { size: number; mood: StarMood; className?: string; /** For whoever tells it where to look. */ onStar?: (star: Star | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const star = useRef<Star | null>(null)
  const first = useRef(mood)
  const tell = useRef(onStar)
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const still = matchMedia('(prefers-reduced-motion: reduce)')
    const s = makeStar(c, first.current, { shader: STAR_SHADER, light: () => document.documentElement.dataset.theme === 'light', calm: () => still.matches })
    star.current = s
    tell.current?.(s)
    s.draw(0)
    // A small one is drawn less often: it is on every page with a message box, for as long as that is open.
    const seen = new IntersectionObserver(([e]) => (e?.isIntersecting ? s.run(size < 80 ? 90 : 33) : s.stop()))
    seen.observe(c)
    return () => {
      seen.disconnect()
      s.free()
      star.current = null
      tell.current?.(null)
    }
  }, [size])
  useEffect(() => star.current?.mood(mood), [mood])
  const pixels = Math.round(size * Math.min(2, Math.max(1, window.devicePixelRatio || 1)))
  return <canvas ref={canvas} width={pixels} height={pixels} style={{ width: size, height: size }} className={cn('voice-star block shrink-0', className)} aria-hidden />
}

/** The star as the icon of a tab: it stands still. */
export function StarIcon({ className }: { className?: string }) {
  return <span className={cn('voice-dot', className)} aria-hidden />
}
