import { useEffect, useState } from 'react'

/** The theme in use ('dark' or 'light'), redrawn when the person changes it, so a picture can be drawn again in the other colours. The phone uses it too. */
export function useThemeName(): string {
  const read = () => document.documentElement.dataset['theme'] ?? 'dark'
  const [theme, setTheme] = useState(read)
  useEffect(() => {
    const watch = new MutationObserver(() => setTheme(read()))
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => watch.disconnect()
  }, [])
  return theme
}
