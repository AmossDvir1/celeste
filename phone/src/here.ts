import type { PhoneRemote, PhoneRemoteAsk } from '@shared/phone'
import { fromB64 } from '@shared/phone'
import { hereBar } from '@shared/phone-here'
import { HoldToTalk, type TalkState } from '@shared/phone-talk'
import { mouth } from './mouth'
import { here, type HereEvent } from './native'
import { useApp } from './store'
import { TAKEN } from './talk'

/*
 * This phone controlled from itself (docs/plans/VOICE_CONTROL_PLAN.md, 7.2). Celeste's bar lies over whatever app is open, and this page goes on behind it:
 * the bar tells it what is pressed, written and said (Here.java), it sends that to the computer as the remote does, and it says what stands on the bar.
 * What is tapped the computer asks the phone for directly (VoiceHands.java), without this page.
 */

const REFUSED = 'Celeste may not use the microphone. Allow it in Android’s settings and start again, or write.'

const message = (err: unknown) => (err instanceof Error ? err.message : 'That did not reach the computer.')

class OnThisPhone {
  /** The computer has it too. Before that, its "nothing is on" is only old news. */
  private begun = false
  private over = false
  private talking: TalkState = { kind: 'off' }
  private wrong = ''
  private shown = ''
  /** The question that waits, or that something is being done. */
  private doing = ''
  private hears: ((sound: Uint8Array) => void) | null = null
  private readonly offs: (() => void)[] = []
  private readonly talk = new HoldToTalk({
    open: async (hears) => {
      this.hears = hears
      await here.mic(true).catch((err: unknown) => {
        throw new Error(message(err) === 'refused' ? REFUSED : TAKEN)
      })
    },
    close: () => {
      this.hears = null
      void here.mic(false).catch(() => undefined)
    },
    send: (piece) => this.call('phone.remoteTalk', piece),
    show: (next) => {
      mouth.holds(next.kind === 'opening' || next.kind === 'on')
      this.talking = next
      this.show()
    }
  })

  constructor(private readonly go: string) {}

  async begins(aloud: boolean): Promise<void> {
    this.offs.push(here.on((e) => this.took(e)))
    try {
      // From the bar on, the phone asks the computer for work, so it is there when the computer looks for it.
      await here.begin(this.go)
      const got = (await this.call('phone.remoteBegin', { where: { kind: 'phone', go: this.go }, minutes: 15, aloud } satisfies PhoneRemoteAsk)) as PhoneRemote
      if (!useApp.getState().remote?.mine) useApp.setState({ remote: got })
      this.begun = true
      this.offs.push(useApp.subscribe((s, was) => (s.remote !== was.remote || s.linkState !== was.linkState) && this.looks()))
      this.looks()
    } catch (err) {
      this.ends(message(err))
      throw err
    }
  }

  ends(why: string): void {
    if (this.over) return
    void here.end(why).catch(() => undefined)
    this.isOver()
  }

  private isOver(): void {
    if (this.over) return
    this.over = true
    this.talk.drop()
    for (const off of this.offs.splice(0)) off()
    if (now === this) now = null
  }

  private looks(): void {
    if (this.over || !this.begun) return
    const { remote } = useApp.getState()
    if (!remote?.on || !remote.mine || !remote.phone) return this.ends(remote?.ended ?? 'It was ended at the computer.')
    const doing = remote.question?.id ?? (remote.state?.kind === 'working' ? 'works' : '')
    if (doing && doing !== this.doing) this.forgets()
    this.doing = doing
    this.show()
  }

  /** What went wrong before is over when something new begins: it would hide what comes of that. */
  private forgets(): void {
    this.wrong = ''
    if (this.talking.kind === 'off') this.talking = { kind: 'off' }
  }

  private took(e: HereEvent): void {
    const asked = useApp.getState().remote?.question?.id ?? null
    if (e.what !== 'sound' && e.what !== 'letGo') this.forgets()
    switch (e.what) {
      case 'sound':
        return this.hears?.(fromB64(e.sound ?? ''))
      case 'hold':
        return this.talk.hold(asked)
      case 'letGo':
        return this.talk.letGo()
      // Their finger has slid off the button before they let go.
      case 'cancel':
        return this.talk.cancel()
      case 'drop':
        return this.talk.drop('That was interrupted, and nothing was done with it. Say it again.')
      case 'yes':
      case 'no':
        // `text`: the question that was on the bar when they pressed it.
        this.talk.drop()
        return this.sends(this.call('phone.remoteAnswer', e.text, { yes: e.what === 'yes' }))
      case 'say': {
        const words = e.text ?? ''
        this.talk.drop()
        return this.sends(this.call('phone.remoteSay', words, asked), () => void here.back(words).catch(() => undefined))
      }
      case 'over':
        return this.isOver()
    }
  }

  private sends(call: Promise<unknown>, lost?: () => void): void {
    this.show()
    call.catch((err: unknown) => {
      this.wrong = message(err)
      this.show()
      lost?.()
    })
  }

  private call(method: Parameters<NonNullable<ReturnType<typeof useApp.getState>['link']>['call']>[0], ...params: unknown[]): Promise<unknown> {
    return useApp.getState().link?.call(method, ...params) ?? Promise.reject(new Error('There is no connection to the computer.'))
  }

  private show(): void {
    if (this.over || !this.begun) return
    const { remote, linkState } = useApp.getState()
    const bar = hereBar(remote, this.talking, linkState === 'connected', this.wrong)
    // The same again would only bring back what has gone away by itself.
    const said = JSON.stringify(bar)
    if (said === this.shown) return
    this.shown = said
    void here.show(bar).catch(() => undefined)
  }
}

let now: OnThisPhone | null = null

/** Celeste's bar comes up over every app. Fails with a sentence for the person. */
export async function controlHere(aloud: boolean): Promise<void> {
  now?.ends('Something new begins.')
  now = new OnThisPhone(`here-${crypto.randomUUID()}`)
  await now.begins(aloud)
}

/** Also without a line to the computer, which finds out by itself then. */
export const stopHere = (): void => now?.ends('You stopped it on the phone.')
