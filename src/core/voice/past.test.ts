import { describe, expect, it } from 'vitest'
import { Past } from './past'

describe('what was said before', () => {
  it('is told to a new conversation, and what the assistant does not know yet to the assistant', () => {
    const past = new Past()
    expect([past.recap(), past.untold()]).toEqual(['', []])
    past.add('person', '  which  one was it ')
    past.add('voice', 'The blue one.')
    past.add('done', 'opened Files')
    past.add('voice', 'It is ready.', true)
    past.add('voice', ' ')
    expect(past.recap()).toBe('[What was said before, the oldest first:\nThe person: which one was it\nYou: The blue one.\nDone for them: opened Files\nYou: It is ready.]')
    expect(past.untold()).toEqual(['They: which one was it', 'Celeste’s voice: The blue one.', 'Done for them: opened Files'])
    past.allTold()
    past.add('person', 'now send it')
    expect(past.untold()).toEqual(['They: now send it'])
  })

  it('does not grow: only the last lines are kept, and none of them is long', () => {
    const past = new Past()
    for (let i = 1; i <= 40; i++) past.add('person', `${i} ${'x'.repeat(500)}`)
    expect(past.untold()).toHaveLength(14)
    expect(past.untold().at(-1)).toMatch(/^They: 40 /)
    expect(Math.max(...past.untold().map((l) => l.length))).toBeLessThan(260)
  })
})
