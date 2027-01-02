/**
 * Tells Inline that something happened: https://useinline.app/docs/events
 *
 *   import { createEvents } from '@useinline/events'
 *   const inline = createEvents(process.env.INLINE_KEY)
 *   inline.send('order.paid', { title: 'New order', details: { total: 49 } })
 */
const WAITS = [1_000, 60_000]

export function createEvents(key, { api = 'https://api.useinline.app/v1' } = {}) {
  // Without a key nothing is sent, so a build or a test that doesn't have it goes on.
  const missing = key === undefined || key === null || key === ''
  if (!missing && (typeof key !== 'string' || !/^inl_(send|live)_[a-z0-9]+$/.test(key))) throw new Error("Inline: this isn't an API key")
  // Our rules keep an API key out of pages. This says so before it is on the internet for long.
  if (!missing && key.startsWith('inl_live_') && typeof document !== 'undefined') throw new Error('Inline: send events from your server. Anyone can read an API key in a page')
  let said = false

  /** Never throws, so it can't break what it tells about. Resolves to whether Inline has the event. */
  async function send(event, { id = own(), ...more } = {}) {
    if (missing) {
      if (!said) console.warn('Inline: events are not sent, because the API key is missing')
      said = true
      return false
    }
    let body
    try {
      body = JSON.stringify({ event, id, ...more })
    } catch (e) {
      console.warn('Inline:', e.message)
      return false
    }
    for (let n = 0; ; n++) {
      let status = 0
      try {
        // keepalive: also when someone leaves the page right after.
        const answer = await fetch(`${api}/events`, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body, keepalive: true, signal: AbortSignal.timeout(10_000) })
        if (answer.ok) return true
        status = answer.status
        const { error } = await answer.json().catch(() => ({}))
        // Trying again helps when Inline is busy or can't be reached. The id makes sure it is only there once.
        if (status < 500 && error?.code !== 'too_many') {
          console.warn(`Inline: ${error?.message ?? status}`)
          return false
        }
      } catch {
        // No connection
      }
      if (n >= WAITS.length) return false
      await new Promise((go) => setTimeout(go, WAITS[n]))
    }
  }
  return { send }
}

const own = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
