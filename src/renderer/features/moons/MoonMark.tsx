import type { MoonRole } from '@shared/moons'
import { useMoonAvatar, useMoonTheme } from './look'
import { roleColor } from './palette'

/** A moon's face, or a plain round dot in its color while the picture is not ready or WebGL is not there. The phone uses it too, so its styles are its own. */
export function MoonMark({ role, second, size = 22, className }: { role: MoonRole; second: boolean; size?: number; className?: string }) {
  const url = useMoonAvatar(role, second)
  const theme = useMoonTheme()
  const mid = roleColor(role, second, theme).mid
  return url ? (
    <span aria-hidden className={className} style={{ display: 'inline-block', flexShrink: 0, width: size, height: size, background: `center / contain no-repeat url(${url})` }} />
  ) : (
    <span aria-hidden className={className} style={{ display: 'inline-block', flexShrink: 0, borderRadius: '50%', width: Math.round(size * 0.6), height: Math.round(size * 0.6), margin: Math.round(size * 0.2), background: mid }} />
  )
}
