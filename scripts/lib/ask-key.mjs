// Asks for a key in the terminal. A star for each character that arrives, so a paste that did not work, or came twice, can be seen. It is never saved.
export function askKey(question) {
  if (!process.stdin.isTTY) throw new Error('Run this in a terminal, so that it can ask for the key.')
  process.stdout.write(question)
  return new Promise((resolve) => {
    let text = ''
    process.stdin.setRawMode(true)
    process.stdin.setEncoding('utf8')
    process.stdin.resume()
    process.stdin.on('data', function read(part) {
      // Some terminals put marks around a paste; they are not part of the key.
      for (const c of part.replace(/\u001b\[[0-9;]*[A-Za-z~]/g, '')) {
        if (c === '\u0003') process.exit(130)
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', read)
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdout.write('\n')
          return resolve(text.trim())
        }
        if (c === '\b' || c === '\u007f') {
          if (text) process.stdout.write('\b \b')
          text = text.slice(0, -1)
        } else if (c > ' ') {
          process.stdout.write('*')
          text += c
        }
      }
    })
  })
}
