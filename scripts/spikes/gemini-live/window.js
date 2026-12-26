// The page of the test window: draws a screen, and reports each click it really receives.
const title = document.getElementById('title')
const say = document.getElementById('say')
const items = document.getElementById('items')

window.test.onShow(({ screen, on }) => {
  title.textContent = screen.title
  items.replaceChildren(
    ...screen.items.map((item) => {
      const b = document.createElement('button')
      b.textContent = item.name
      b.classList.toggle('on', on.includes(item.id))
      b.addEventListener('click', () => {
        window.test.clicked(item.id)
        b.classList.add('hit')
      })
      b.dataset.id = item.id
      return b
    })
  )
  // Where each button is, so the clicks are aimed at what is really on the screen.
  const rects = {}
  for (const b of items.children) {
    const r = b.getBoundingClientRect()
    rects[b.dataset.id] = { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }
  window.test.shown(rects)
})
window.test.onSay((text) => { say.textContent = text })
