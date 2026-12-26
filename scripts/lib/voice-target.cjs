// A window of our own for the voice control check (scripts/voice-check.mjs): a small program with a few screens, two kinds of switches, two buttons
// with one name, a Send button, and a dialog of its own. It writes down every click and every key it gets, for the check to read. It is never part of
// Celeste. The page is its own title, so a check can find it.
const { app, BrowserWindow } = require('electron')

const title = process.env.TARGET_TITLE ?? 'Voice control target'
const page = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>
  body{font:20px sans-serif;margin:20px;background:#fff;color:#111}
  button{font:inherit;padding:8px 16px;margin:0 8px 8px 0}
  input[type=text]{font:inherit;width:420px}
  label{display:block;margin:10px 0}
</style>
<h3 id="where"></h3><div id="screen"></div>
<p><input type="text" id="notes" aria-label="Notes"></p>
<script>
  window.log = []; window.keys = []; window.opens = 250
  const at = document.getElementById('screen'), where = document.getElementById('where')
  const on = { Bluetooth: false, 'Dark mode': true }
  // What a button opens: another screen, or nothing.
  const SCREENS = {
    home: { Settings: 'settings', Mail: 'mail', Help: null },
    // Like a real music program: it has to be searched, the rows come from the internet, and a row starts with a double click.
    music: { Home: null, 'What do you want to play?~': null, Library: null },
    settings: { Back: 'home', Display: 'display', Bluetooth: 'switch' },
    display: { Back: 'settings', 'Dark mode': 'box', 'More#a': null, 'More#b': null },
    mail: { Back: 'home', Send: null, 'Ask me': 'dialog' }
  }
  // A search field that opens a list is a "combobox" to a screen reader, as in Spotify and at Google. Below it come the rows.
  const SONGS = ['Blue Train', 'Giant Steps', 'Naima']
  const search = (label) => {
    const all = document.createElement('div'), f = document.createElement('input'), rows = document.createElement('div')
    f.type = 'text'; f.placeholder = label; f.setAttribute('role', 'combobox'); f.value = window.old || ''
    rows.setAttribute('role', 'list')
    f.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return
      window.log.push('search ' + f.value); rows.textContent = ''
      setTimeout(() => {
        for (const song of SONGS) {
          const row = document.createElement('div'), play = document.createElement('button')
          row.setAttribute('role', 'listitem'); row.setAttribute('aria-label', song); row.tabIndex = 0
          play.textContent = 'Play'; play.onclick = () => window.log.push('play ' + song)
          const name = document.createElement('span'); name.textContent = song + ' '; name.style.cssText = 'display:inline-block;width:260px'
          row.append(name, play); row.ondblclick = () => window.log.push('open ' + song); row.style.padding = '6px'
          rows.append(row)
        }
      }, 700)
    })
    all.append(f, rows)
    return all
  }
  window.go = (name) => {
    // A screen that was still on its way does not come after this one.
    clearTimeout(window.soon)
    window.at = name; where.textContent = name; at.textContent = ''
    for (const [key, to] of Object.entries(SCREENS[name])) {
      const label = key.split('#')[0]
      if (key.endsWith('~')) { at.append(search(key.slice(0, -1))); continue }
      if (to === 'box') {
        const l = document.createElement('label'), box = document.createElement('input')
        box.type = 'checkbox'; box.checked = on[label]
        box.onchange = () => { on[label] = box.checked; window.log.push(key + (box.checked ? ' on' : ' off')) }
        l.append(box, ' ' + label); at.append(l)
        continue
      }
      const b = document.createElement('button')
      b.textContent = label
      if (to === 'switch') { b.setAttribute('role', 'switch'); b.setAttribute('aria-checked', String(on[label])) }
      b.onclick = () => {
        if (to === 'switch') { on[label] = !on[label]; b.setAttribute('aria-checked', String(on[label])); window.log.push(key + (on[label] ? ' on' : ' off')); return }
        window.log.push(key)
        if (to === 'dialog') window.open('about:blank#dialog')
        // A real program needs a moment to open a screen, and shows the old one until then.
        else if (to) { clearTimeout(window.soon); window.soon = setTimeout(() => window.go(to), window.opens) }
      }
      at.append(b)
    }
  }
  document.addEventListener('keydown', (e) => window.keys.push(e.key), true)
  window.go('home')
</script>`

const at = { x: Number(process.env.TARGET_X ?? 1000), y: Number(process.env.TARGET_Y ?? 250) }

app.whenReady().then(() => {
  const win = new BrowserWindow({ ...at, width: 620, height: 420, title, autoHideMenuBar: true, webPreferences: { sandbox: true, backgroundThrottling: false } })
  // "Ask me" opens a dialog that belongs to the window and holds it, as "Delete this?" does in a real program.
  win.webContents.setWindowOpenHandler(() => {
    const dialog = new BrowserWindow({ parent: win, modal: true, x: at.x + 120, y: at.y + 120, width: 360, height: 200, title: 'Are you sure?', autoHideMenuBar: true, webPreferences: { sandbox: true } })
    void dialog.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent('<!doctype html><title>Are you sure?</title><body style="font:20px sans-serif;margin:20px"><p>Go on?</p><button onclick="window.close()">OK</button> <button onclick="window.close()">Cancel</button></body>')
    )
    return { action: 'deny' }
  })
  void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page))
})
app.on('window-all-closed', () => app.quit())
