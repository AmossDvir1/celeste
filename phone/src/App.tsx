import { useEffect } from 'react'
import { useApp } from './store'
import { Setup } from './screens/Setup'
import { Home } from './screens/Home'
import { Chat, NewChat } from './screens/Chat'
import { Remote } from './screens/Remote'
import { GlowDefs } from './ui'
import { CardSheet } from './CardSheet'
import { FileViewer } from './FileViewer'
import { Toast } from './Toast'

function useTheme() {
  const pref = useApp((s) => s.prefs.theme)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && media.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#080c17' : '#f7f8fc')
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [pref])
}

export function App() {
  const screen = useApp((s) => s.screen)
  const toast = useApp((s) => s.toast)
  useTheme()
  return (
    <div className="app">
      <GlowDefs />
      <div className="screen" key={screen.name === 'chat' ? `chat-${screen.id}` : screen.name}>
        {screen.name === 'setup' && <Setup />}
        {screen.name === 'home' && <Home tab={screen.tab} />}
        {screen.name === 'chat' && <Chat id={screen.id} />}
        {screen.name === 'new' && <NewChat />}
        {screen.name === 'remote' && <Remote />}
      </div>
      <CardSheet />
      <FileViewer />
      {toast && <Toast key={toast.at} toast={toast} />}
    </div>
  )
}
