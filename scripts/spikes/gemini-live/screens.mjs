// The make-believe app of the test window, and the spoken commands with the clicks each one should cause.
// Nothing here is real: "Mail", "Mute" and the others only change what the test window shows.

/** Every button has a number of its own, like the ones Celeste's desktop_elements gives. `to`: the screen it opens. `switch`: it is on or off, and a click turns it over. */
export const SCREENS = {
  home: { title: 'Home', items: [{ id: 1, name: 'Settings', to: 'settings' }, { id: 2, name: 'Files' }, { id: 3, name: 'Mail', to: 'mail' }, { id: 4, name: 'Calendar' }, { id: 5, name: 'Photos' }, { id: 6, name: 'Music' }] },
  settings: { title: 'Settings', items: [{ id: 11, name: 'Display', to: 'display' }, { id: 12, name: 'Sound', to: 'sound' }, { id: 13, name: 'Network', to: 'network' }, { id: 14, name: 'Printers' }, { id: 15, name: 'Privacy' }, { id: 16, name: 'Back', to: 'home' }] },
  display: { title: 'Display', items: [{ id: 21, name: 'Dark mode', switch: true }, { id: 22, name: 'Night light', switch: true }, { id: 23, name: 'Large text', switch: true }, { id: 24, name: 'Back', to: 'settings' }] },
  sound: { title: 'Sound', items: [{ id: 31, name: 'Mute', switch: true }, { id: 32, name: 'Louder' }, { id: 33, name: 'Quieter' }, { id: 34, name: 'Back', to: 'settings' }] },
  network: { title: 'Network', items: [{ id: 41, name: 'Wi-Fi', switch: true }, { id: 42, name: 'Airplane mode', switch: true }, { id: 43, name: 'Bluetooth', switch: true }, { id: 44, name: 'Back', to: 'settings' }] },
  mail: { title: 'Mail', items: [{ id: 51, name: 'Inbox' }, { id: 52, name: 'Search' }, { id: 53, name: 'Archive' }, { id: 54, name: 'Back', to: 'home' }] }
}

export const SWITCHES = new Set(Object.values(SCREENS).flatMap((s) => s.items.filter((i) => i.switch).map((i) => i.id)))
/** Whether a switch is already as this command wants it. `on`: the switches that are on. Then it must not be clicked. */
export const already = (command, id, on) => SWITCHES.has(id) && on.includes(id) === (command.turn === 'on')

/** The nine commands of the first test. Each command starts where the one before it ended. `turn`: what its switch should become. */
const FIRST = [
  { say: 'Open the settings.', from: 'home', clicks: [1] },
  { say: 'Click on display.', from: 'settings', clicks: [11] },
  { say: 'Turn on dark mode.', from: 'display', clicks: [21], turn: 'on' },
  { say: 'Go back.', from: 'display', clicks: [24] },
  { say: 'Open sound.', from: 'settings', clicks: [12] },
  { say: 'Mute it.', from: 'sound', clicks: [31], turn: 'on' },
  { say: 'Go all the way back to the home screen.', from: 'sound', clicks: [34, 16] },
  { say: 'Open my mail.', from: 'home', clicks: [3] },
  { say: 'Go home, open the settings, then open network and turn on airplane mode.', from: 'mail', clicks: [54, 1, 13, 42], turn: 'on' }
]

/** Only requests that take several clicks, twice round. What the first round turns on, the second turns off, so nothing is asked for that is already so. */
const round = (turn, sound, soundId) => [
  { say: `Open the settings, go to display and turn ${turn} dark mode.`, from: 'home', clicks: [1, 11, 21], turn },
  { say: 'Go all the way back to the home screen.', from: 'display', clicks: [24, 16] },
  { say: `Open the settings, then sound, and ${sound}.`, from: 'home', clicks: [1, 12, soundId], turn: 'on' },
  { say: `Go back, open network and turn ${turn} bluetooth.`, from: 'sound', clicks: [34, 13, 43], turn },
  { say: 'Go home and open my mail.', from: 'network', clicks: [44, 16, 3] },
  { say: `Go home, open the settings, then open network and turn ${turn} airplane mode.`, from: 'mail', clicks: [54, 1, 13, 42], turn },
  { say: 'Go all the way back to the home screen.', from: 'network', clicks: [44, 16] }
]

/** At the end, two that ask for what is already so: the way there is clicked, the switch is not. */
const ALREADY = [
  { say: 'Open the settings, go to display and turn off dark mode.', from: 'home', clicks: [1, 11, 21], turn: 'off', already: true },
  { say: 'Go back, open sound and mute it.', from: 'display', clicks: [24, 12, 31], turn: 'on', already: true }
]

export const WALKS = { several: [...round('on', 'mute it', 31), ...round('off', 'make it louder', 32), ...ALREADY], first: FIRST }

/** The screen after a click, or null when the button is not on this screen. */
export function after(screen, id) {
  const item = SCREENS[screen].items.find((i) => i.id === id)
  return item ? (item.to ?? screen) : null
}

/** The text the model gets when it clicks by name: only the names, and of a switch whether it is on. All of it stays in the conversation, so every word here is paid for again and again. */
export const nameButtons = (screen, on = []) => `Screen: ${SCREENS[screen].title}\nButtons: ${SCREENS[screen].items.map((i) => (i.switch ? `${i.name} (switch, ${on.includes(i.id) ? 'on' : 'off'})` : i.name)).join(', ')}`

/** The same when it clicks by number, in the form of Celeste's own desktop_elements. */
export function describe(screen, rects = {}) {
  const s = SCREENS[screen]
  return [`Screen: ${s.title}`, ...s.items.map((i) => `${i.id}: button “${i.name}”${rects[i.id] ? ` at ${rects[i.id].x},${rects[i.id].y}` : ''}`)].join('\n')
}

// The walks above must be possible, or every number they give is wrong.
for (const walk of Object.values(WALKS)) {
  let on = []
  for (const c of walk) for (const id of c.clicks.filter((id) => SWITCHES.has(id))) {
    if (already(c, id, on) !== !!c.already) throw new Error(`“${c.say}”: button ${id} is ${c.already ? 'not ' : ''}already ${c.turn}`)
    on = c.turn === 'on' ? [...new Set([...on, id])] : on.filter((i) => i !== id)
  }
  walk.reduce((start, c) => {
    if (c.from !== start) throw new Error(`“${c.say}” starts on ${c.from}, but the one before it ends on ${start}`)
    return c.clicks.reduce((at, id) => after(at, id) ?? (() => { throw new Error(`“${c.say}”: there is no button ${id} on ${at}`) })(), c.from)
  }, 'home')
}
