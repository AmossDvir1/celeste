import type { TimelineItem } from '@/stores/types'

/** How a run ended, in a sentence for the person. The phone uses it too. */
export function endedText(item: Pick<Extract<TimelineItem, { kind: 'moonsEnded' }>, 'why' | 'left' | 'note'>): string {
  switch (item.why) {
    case 'rounds': {
      const left = item.left ?? 0
      return `Two rounds are done, and ${left} ${left === 1 ? 'note is' : 'notes are'} left. Say what you want to do.`
    }
    case 'declined':
      return 'The plan was not agreed. Say what to change.'
    case 'stopped':
      return 'You stopped this run.'
    case 'failed':
      return 'The run could not go on.'
    case 'unread':
      return 'The answer could not be read as notes, so it is shown as it is.'
    default:
      return item.note ?? ''
  }
}
