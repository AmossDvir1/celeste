import { describe, expect, it } from 'vitest'
import { kindOf, SKILLS, validKind } from './voice-skills'

describe('what helps in one kind of program', () => {
  it('knows the kind by the program, and in a browser by the page', () => {
    expect([kindOf('Settings'), kindOf('הגדרות'), kindOf('OUTLOOK'), kindOf('olk', 'Inbox - Outlook'), kindOf('Spotify'), kindOf('Mail')]).toEqual(['settings', 'settings', 'mail', undefined, 'music', 'mail'])
    expect([kindOf('msedge', 'Inbox (3) - Gmail'), kindOf('chrome', 'YouTube Music'), kindOf('chrome', 'Recipes'), kindOf('WINWORD', 'A letter about music'), kindOf('')]).toEqual(['mail', 'music', undefined, undefined, undefined])
    expect([validKind('mail'), validKind('bank'), validKind(3)]).toEqual(['mail', undefined, undefined])
  })
  it('is short: it is read again at every step', () => {
    for (const s of Object.values(SKILLS)) expect(s.length).toBeLessThan(480)
  })
})
