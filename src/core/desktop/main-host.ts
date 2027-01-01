import type { DesktopAction, DesktopBarState, DesktopResult, DesktopShot, ElementsResult, FindResult, Inspection, NamesResult, OpenResult, ProgramResult, ResolveResult, WindowHow, WindowInfo } from '@shared/desktop'
import type { EarHow } from '@shared/voice'
import type { DeviceAsk, DeviceFacts } from '@shared/voice-device'
import type { VoiceEar } from '../voice/service'
import type { DesktopHost } from './control'

/**
 * The desktop host as Core sees it: the real one lives in the main process (the screen, the input, the windows), and this asks it over
 * the line Core already has to the main process.
 */
export class MainDesktopHost implements DesktopHost, VoiceEar {
  private next = 0
  private readonly waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  constructor(private readonly post: (message: unknown) => void) {}

  /** The main process answered. */
  reply(message: { id?: number; ok?: boolean; result?: unknown; error?: string }): void {
    if (typeof message.id !== 'number') return
    const w = this.waiting.get(message.id)
    if (!w) return
    this.waiting.delete(message.id)
    clearTimeout(w.timer)
    if (message.ok) w.resolve(message.result)
    else w.reject(new Error(message.error ?? 'The desktop call failed.'))
  }

  private call<T>(method: string, arg?: unknown, timeoutMs = 20_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = ++this.next
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error('The computer did not answer in time.'))
      }, timeoutMs)
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.post({ type: 'desktop-call', id, method, arg })
    })
  }

  unsupported(): Promise<string | null> {
    return this.call<string | null>('unsupported')
  }

  /** Whether the computer is locked: then nobody can control it, and a phone should hear why. */
  locked(): Promise<boolean> {
    return this.call<boolean>('locked')
  }

  screenshot(): Promise<DesktopShot> {
    return this.call<DesktopShot>('screenshot')
  }

  async mark(): Promise<void> {
    await this.call('mark')
  }

  settle(mostMs: number): Promise<{ ms: number; still: boolean }> {
    return this.call('settle', { mostMs })
  }

  act(action: DesktopAction): Promise<DesktopResult> {
    return this.call<DesktopResult>('act', action, 30_000)
  }

  windows(never: string[]): Promise<WindowInfo[]> {
    return this.call<WindowInfo[]>('windows', { never })
  }

  focus(id: number): Promise<{ ok: true; title: string; app: string } | { ok: false; reason: string }> {
    return this.call('focus', { id })
  }

  inspect(action: DesktopAction): Promise<Inspection> {
    return this.call<Inspection>('inspect', action)
  }

  elements(windowId?: number): Promise<ElementsResult> {
    return this.call<ElementsResult>('elements', { window: windowId }, 30_000)
  }

  resolve(id: number): Promise<ResolveResult> {
    return this.call<ResolveResult>('resolve', { id })
  }

  find(name: string): Promise<FindResult> {
    return this.call<FindResult>('find', { name })
  }

  /** The first time, Windows is asked for all that is installed, which can take a slow computer a while. */
  program(name: string, other = false, of?: string[]): Promise<ProgramResult> {
    return this.call<ProgramResult>('program', { name, ...(other ? { other } : {}), ...(of ? { of } : {}) }, 50_000)
  }

  arrange(how: WindowHow, program = ''): Promise<{ ok: true; app: string; same?: true } | { ok: false; reason: string }> {
    return this.call('arrange', { how, ...(program ? { program } : {}) })
  }

  open(id: string): Promise<OpenResult> {
    return this.call<OpenResult>('open', { id }, 40_000)
  }

  openAddress(url: string): Promise<OpenResult> {
    return this.call<OpenResult>('openAddress', { url }, 30_000)
  }

  device(ask: DeviceAsk): Promise<DeviceFacts | null> {
    return this.call<DeviceFacts | null>('device', ask)
  }

  names(begins: boolean, light = false): Promise<NamesResult> {
    return this.call<NamesResult>('names', { begins, ...(light ? { light } : {}) })
  }

  async field(back: boolean): Promise<void> {
    await this.call('field', { back })
  }

  // The microphone, the talk key and Celeste's own voice (src/main/voice/ear.ts).

  async leaveField(): Promise<void> {
    await this.call('field', { back: true, leave: true })
  }

  listen(how: EarHow | null): Promise<string | null> {
    return this.call<string | null>('ear', how)
  }

  play(piece: Uint8Array): void {
    void this.call('ear.play', piece).catch(() => undefined)
  }

  hush(): void {
    void this.call('ear.hush').catch(() => undefined)
  }

  /** The computer's screen as video for a phone (src/main/desktop/watch.ts): answers the phone's offer. */
  watchStart(phoneId: string, offer: string, servers: { urls: string[]; username?: string; credential?: string }[]): Promise<string> {
    return this.call<string>('watch.start', { phoneId, offer, servers }, 30_000)
  }

  async watchStop(phoneId?: string): Promise<void> {
    await this.call('watch.stop', phoneId ?? null)
  }

  async bar(state: DesktopBarState | null, last?: string, well?: boolean): Promise<void> {
    await this.call('bar', state ?? (last ? { last, ...(well ? { well } : {}) } : null))
  }
}
