import { useEffect } from 'react'
import { PanelLeft } from 'lucide-react'
import { BrowserPanel } from '@/features/browser/BrowserPanel'
import { CanvasPanel } from '@/features/canvas/CanvasPanel'
import { LinkChoiceDialog } from '@/features/browser/LinkChoiceDialog'
import { startBrowser } from '@/stores/browser'
import { ChatHome } from '@/features/chat/ChatHome'
import { CompactApp } from '@/features/compact/CompactApp'
import { AddDeviceDialog } from '@/features/devices/AddDeviceDialog'
import { McpDialog, McpImportDialog } from '@/features/tools/McpDialog'
import { FolderPicker } from '@/features/devices/FolderPicker'
import { ConversationView } from '@/features/chat/ConversationView'
import { ProjectBar } from '@/features/develop/ProjectBar'
import { ChangesPanel, TerminalPanel } from '@/features/develop/panels'
import { FilesPanel } from '@/features/develop/FilesPanel'
import { SearchDialog } from '@/features/search/SearchDialog'
import { PhonePairingDialog } from '@/features/phone/PhonePairingDialog'
import { SettingsDialog } from '@/features/settings/SettingsDialog'
import { ToolsPanel } from '@/features/tools/ToolsPanel'
import { VoiceDialog, VoiceScreen } from '@/features/voice/VoiceScreen'
import { Wizard } from '@/features/wizard/Wizard'
import { WorkflowsScreen } from '@/features/workflows/WorkflowsScreen'
import { Toasts } from '@/components/Toasts'
import { IconButton, TooltipProvider } from '@/components/ui'
import { useRuns } from '@/stores/runs'
import { useSessions } from '@/stores/sessions'
import { useSettings } from '@/stores/settings'
import { chatsOf, startLayout, useUi } from '@/stores/ui'
import { useWorkflows } from '@/stores/workflows'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'

function MainPanel() {
  const shown = useUi((s) => s.mode)
  const mode = chatsOf(shown)
  const activeId = useSessions((s) => (mode ? s.active[mode] : null))
  const send = useSessions((s) => s.send)

  if (!mode) return <WorkflowsScreen />
  if (activeId) return <ConversationView key={activeId} sessionId={activeId} />
  if (mode === 'voice') return <VoiceScreen />
  return (
    <ChatHome
      key={mode}
      mode={mode}
      onSend={(input) => send(mode, input)}
      extras={mode === 'develop' ? <ProjectBar /> : undefined}
    />
  )
}

function RightPanel() {
  const panel = useUi((s) => s.rightPanel)
  const mode = useUi((s) => s.mode)
  const browserWidth = useUi((s) => s.browserWidth)
  const chats = chatsOf(mode)
  const activeId = useSessions((s) => (chats ? s.active[chats] : null))
  if (!panel) return null
  // Develop panels only make sense in Develop.
  if (mode === 'workflows') return null
  if (panel !== 'tools' && ((mode === 'voice' && !activeId) || (panel !== 'browser' && panel !== 'canvas' && mode !== 'develop'))) return null
  // The drawing board: for a chat in either mode, and for the page where one starts.
  if (panel === 'canvas') {
    return (
      <div className="animate-slide-in-right h-full shrink-0" style={{ width: 560, maxWidth: '70%' }}>
        <CanvasPanel />
      </div>
    )
  }
  // The browser belongs to a chat, in Chat as well as in Develop, and is wider than the others (and can be dragged wider).
  if (panel === 'browser') {
    if (!activeId) return null
    return (
      <div className="animate-slide-in-right h-full shrink-0" style={{ width: browserWidth, maxWidth: '70%' }}>
        <BrowserPanel key={activeId} chatId={activeId} />
      </div>
    )
  }
  return (
    <div className="animate-slide-in-right h-full w-[400px] shrink-0">
      {panel === 'tools' && <ToolsPanel />}
      {panel === 'files' && <FilesPanel />}
      {panel === 'changes' && <ChangesPanel />}
      {panel === 'terminal' && <TerminalPanel />}
    </div>
  )
}

/** A notification was clicked while Celeste was in the tray: show the chat or the workflow run that needs the person. */
function useOpenFromNotification() {
  useEffect(() => {
    return window.celeste?.onOpen(({ kind, target }) => {
      if (kind === 'chat') {
        const session = useSessions.getState().sessions[target]
        if (!session) return
        useUi.getState().setMode(session.mode)
        useSessions.getState().open(target)
      } else if (kind === 'schedules') {
        useUi.getState().setMode('workflows')
        useWorkflows.getState().close()
      } else {
        useUi.getState().setMode('workflows')
        void useRuns.getState().load(target).then(() => useRuns.getState().watch(target))
      }
    })
  }, [])
}

/** Keyboard shortcuts for the whole window. */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const ui = useUi.getState()
      const settings = useSettings.getState()
      const key = e.key.toLowerCase()
      if (key === 'k') {
        e.preventDefault()
        ui.setSearchOpen(true)
      } else if (key === ',') {
        e.preventDefault()
        ui.openSettings()
      } else if (key === 'm' && e.shiftKey) {
        e.preventDefault()
        ui.toggleCompact()
      } else if (key === 'b' && e.shiftKey) {
        e.preventDefault()
        ui.toggleRight('browser')
      } else if (key === 'b') {
        e.preventDefault()
        settings.set({ sidebarCollapsed: !settings.sidebarCollapsed })
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        e.preventDefault()
        ui.setMode((['chat', 'develop', 'workflows', 'voice'] as const)[Number(key) - 1])
      } else if (key === 'n') {
        e.preventDefault()
        // From a tab without chats a new session is a chat.
        const mode = chatsOf(ui.mode) ?? 'chat'
        if (mode !== ui.mode) ui.setMode(mode)
        useSessions.getState().home(mode)
        ui.resetDraft()
      }
    }
    // Dropping a file outside a drop zone must not make the window navigate to it.
    const stop = (e: DragEvent) => e.preventDefault()
    window.addEventListener('keydown', onKey)
    window.addEventListener('dragover', stop)
    window.addEventListener('drop', stop)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dragover', stop)
      window.removeEventListener('drop', stop)
    }
  }, [])
}

export function App() {
  const bare = new URLSearchParams(window.location.search).get('bare')
  const collapsed = useSettings((s) => s.sidebarCollapsed)
  const set = useSettings((s) => s.set)
  const wizardOpen = useUi((s) => s.wizardOpen)
  const compact = useUi((s) => s.compact)
  const settingsOpen = useUi((s) => s.settingsOpen)
  useShortcuts()
  useOpenFromNotification()
  // The window's shape (the full window or the small side window) is the main process's; this follows it.
  useEffect(() => startLayout(), [])
  // Settings and the setup wizard need room: they open in the full window.
  useEffect(() => {
    if (compact && (settingsOpen || wizardOpen)) useUi.getState().setCompact(false)
  }, [compact, settingsOpen, wizardOpen])
  // What the browser's pages are doing (tabs, questions, downloads) is told by the main process.
  useEffect(() => startBrowser(), [])

  // First run: show the setup wizard once.
  useEffect(() => {
    if (!useSettings.getState().wizardDone) useUi.getState().setWizardOpen(true)
  }, [])

  // `?bare=chat` renders the Chat home alone at any size. The comparison script uses it to match the picture.
  if (bare === 'chat') {
    return (
      <TooltipProvider>
        <div className="h-screen w-screen bg-canvas">
          <ChatHome mode="chat" onSend={() => {}} greeting="Good morning" />
        </div>
      </TooltipProvider>
    )
  }

  return (
    <TooltipProvider>
      <div className="flex h-screen w-screen flex-col bg-canvas text-ink">
        {/* While the setup wizard is open it is all there is: nothing behind it can be reached with the keyboard or a screen reader. */}
        <div inert={wizardOpen} className="flex min-h-0 flex-1 flex-col">
          {compact ? (
            <CompactApp />
          ) : (
            <>
              <TopBar />
              <div className="flex min-h-0 flex-1 gap-3 px-3 pb-3">
                {!collapsed && <Sidebar />}
                <main className="relative flex min-w-0 flex-1 gap-3">
                  {collapsed && (
                    <div className="absolute top-3 left-3 z-30">
                      <IconButton label="Show sidebar (Ctrl+B)" onClick={() => set({ sidebarCollapsed: false })}>
                        <PanelLeft className="h-[18px] w-[18px]" />
                      </IconButton>
                    </div>
                  )}
                  <div className="relative min-w-0 flex-1 overflow-hidden rounded-2xl border border-edge bg-panel">
                    <MainPanel />
                  </div>
                  <RightPanel />
                </main>
              </div>
            </>
          )}
        </div>
        {wizardOpen && <Wizard />}
        <SettingsDialog />
        <SearchDialog />
        <AddDeviceDialog />
        <McpDialog />
        <McpImportDialog />
        <FolderPicker />
        <PhonePairingDialog />
        <LinkChoiceDialog />
        <VoiceDialog />
        <Toasts />
      </div>
    </TooltipProvider>
  )
}
