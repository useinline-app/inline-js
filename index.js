/**
 * Inline guard for JavaScript: Cloudflare Workers, Next.js, Node, Deno and Bun. No dependencies.
 *
 * Sends visitors without a pass to your waiting room, and lets the ones who have waited through.
 * A pass is checked right here with your room's secret, so visitors who were let in cost no extra call.
 *
 * Keep the secret on your server. How to use it: https://useinline.app/docs/snippets
 */

const QUEUE = 'https://queue.useinline.app'
/** How long the room's state is reused, and how long to wait for it, in ms. */
const FRESH = 5000
const PATIENCE = 1500
/** How long timings are added up before the room hears them, in ms. */
const TELL_AFTER = 5000

/**
 * Checks one request. Answers with a Response to send instead of your page, or null to go on.
 *
 * With guard.timed(request, () => fetch(request), ctx) in place of fetch(request), it also tells your waiting room how
 * fast your site answers, so people are let in at a pace it can take. That comes with advanced usage.
 */
export function createGuard(options) {
  // match: paths to protect. except: paths to leave alone. bypass(request): true lets a request through.
  // whenDown: 'open' lets new visitors through when the waiting room can't be reached, 'closed' holds them.
  const { room, secret, match = ['/*'], except = [], bypass, whenDown = 'open' } = options
  if (!/^[a-z0-9]{12}$/.test(room ?? '')) throw new Error('Inline: room is missing or wrong')
  if (!secret) throw new Error('Inline: secret is missing')
  // origin: your public address, for when request.url holds an internal one.
  const { origin } = options
  const queue = (options.queue ?? QUEUE).replace(/\/$/, '')
  const cookie = `inl_${room}`
  const on = match.map(pattern)
  const off = except.map(pattern)
  let key
  let known = { at: -Infinity, wait: true }

  /** Whether the room makes people wait now. Turned off or unreachable, it doesn't have to. */
  async function mustWait() {
    if (Date.now() - known.at < FRESH) return known.wait
    let wait = whenDown === 'closed'
    try {
      const response = await fetch(`${queue}/r/${room}/status`, { signal: AbortSignal.timeout(PATIENCE) })
      if (response.ok) wait = !['draft', 'ended'].includes((await response.json()).status)
      else console.error(`Inline: the waiting room ${room} answered ${response.status}`)
    } catch (e) {
      console.error(`Inline: can't reach the waiting room ${room}`, e)
    }
    known = { at: Date.now(), wait }
    return wait
  }

  const protects = (path) => {
    const paths = spellings(path)
    return paths.some((p) => on.some((o) => o.test(p))) && !paths.every((p) => off.some((o) => o.test(p)))
  }
  const importKey = async () => (key ??= await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']))

  const guard = async (request) => {
    const url = new URL(request.url)
    if (!protects(url.pathname) || bypass?.(request)) return null

    await importKey()
    const now = Date.now() / 1000
    // An app sends its pass in a header, or 'none' when it doesn't have one yet.
    const app = request.headers.get('X-Inline-Pass')
    const held = (await readPass(key, room, app, now)) ?? (await readPass(key, room, cookieValue(request.headers.get('Cookie'), cookie), now))
    const handed = url.searchParams.get('inline_pass')
    if (handed !== null) {
      // Back from the waiting room. The pass moves to a cookie, and out of the address so it isn't shared by accident.
      const pass = await readPass(key, room, handed, now)
      const fresh = pass && pass.h > now
      url.searchParams.delete('inline_pass')
      if (fresh || held) {
        const clean = url.pathname.replace(/^\/{2,}/, '/') + url.search
        // Next.js only takes whole addresses here, and makes them relative itself.
        const headers = new Headers({ Location: 'nextUrl' in request ? new URL(clean, origin ?? url).href : clean, 'Cache-Control': 'no-store' })
        if (fresh) headers.append('Set-Cookie', `${cookie}=${handed}; Path=/; Max-Age=${Math.floor(pass.exp - now)}; HttpOnly; Secure; SameSite=Lax`)
        return new Response(null, { status: 303, headers })
      }
    }
    if (held || !(await mustWait())) return null

    const line = `${queue}/r/${room}?return=${encodeURIComponent(origin ? new URL(url.pathname.replace(/^\/{2,}/, '/') + url.search, origin).href : url.href)}`
    const mode = request.headers.get('Sec-Fetch-Mode')
    // A script or an app can't show the waiting room, so it is told where it is.
    if (app !== null || (mode && mode !== 'navigate') || wantsData(request.headers.get('Accept'))) return Response.json({ error: { code: 'queue', message: 'Wait in line first', url: line } }, { status: 429, headers: { 'Cache-Control': 'no-store' } })
    return new Response(null, { status: 303, headers: { Location: line, 'Cache-Control': 'no-store' } })
  }

  /* ---------- how fast the site answers ---------- */

  let gathered
  let quietUntil = 0

  /** Counts one answer. Gives back something to wait for when the room is told about it, which happens every few seconds. */
  function note(status, ms) {
    // Redirects and missing pages are quick and say little, and a refusal is about the visitor.
    if (Date.now() < quietUntil || !(status >= 500 || (status >= 200 && status < 300) || status === 304)) return
    // Workers may stop a timer when nobody waits for it. Then these are old, and it starts over.
    const starts = !gathered || Date.now() - gathered.from > 3 * TELL_AFTER
    if (starts) gathered = { from: Date.now(), times: {}, failed: 0 }
    if (status >= 500) gathered.failed++
    else {
      // Steps on a scale where each is 10% longer than the one before.
      const step = Math.round(Math.log(Math.min(60_000, Math.max(1, ms))) / Math.log(1.1))
      gathered.times[step] = (gathered.times[step] ?? 0) + 1
    }
    if (starts) return tell(gathered)
  }

  async function tell(mine) {
    await new Promise((done) => setTimeout(done, TELL_AFTER)?.unref?.())
    if (gathered === mine) gathered = undefined
    // Without an answer it is quiet for a minute.
    let quiet = 60
    try {
      const text = new TextEncoder()
      const said = base64(text.encode(JSON.stringify({ s: 'timings', i: room, at: Math.floor(Date.now() / 1000), times: mine.times, failed: mine.failed })))
      const signature = base64(new Uint8Array(await crypto.subtle.sign('HMAC', await importKey(), text.encode(said))))
      const response = await fetch(`${queue}/r/${room}/timings`, { method: 'POST', body: `${said}.${signature}`, signal: AbortSignal.timeout(PATIENCE) })
      if (response.ok) quiet = (await response.json()).quiet
    } catch {
      // It is only a hint for the pace. Your site goes on as always.
    }
    quietUntil = Date.now() + quiet * 1000
  }

  /** Only protected pages count. What a page asks for later differs too much, and our own check is counted already. */
  guard.counts = (request) => {
    const { method, headers } = request
    return method === 'GET' && ['navigate', null].includes(headers.get('Sec-Fetch-Mode')) && /text\/html/i.test(headers.get('Accept') ?? '') && !headers.get('User-Agent')?.startsWith('Inline-Check/') && protects(new URL(request.url).pathname)
  }
  guard.note = note
  guard.timed = async (request, respond, ctx) => {
    if (!guard.counts(request)) return respond()
    const from = Date.now()
    let status = 500
    try {
      const response = await respond()
      status = response.status
      return response
    } finally {
      const told = note(status, Date.now() - from)
      if (told) ctx?.waitUntil?.(told)
    }
  }
  return guard
}

/** For Express, Connect and plain Node servers. `origin` is your public address, such as https://shop.example.com. Needed when a proxy changes the Host header. */
export function nodeGuard(options) {
  const { origin } = options
  const guard = createGuard(options)
  return (req, res, next) => {
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value)
    // Express cuts the path off req.url inside a router, so the whole one is read first.
    const path = (req.originalUrl ?? req.url).replace(/^\/{2,}/, '/')
    Promise.resolve()
      .then(() => new Request(new URL(path, origin ?? `https://${req.headers.host}`), { headers }))
      .then(async (request) => {
        const response = await guard(request)
        if (!response) {
          const from = Date.now()
          if (req.method === 'GET' && guard.counts(request)) res.on('finish', () => void guard.note(res.statusCode, Date.now() - from))
          return next()
        }
        res.statusCode = response.status
        response.headers.forEach((value, name) => res.setHeader(name, value))
        res.end(await response.text())
      })
      .catch(next)
  }
}

/** The pass if it is genuine, for this room and not over, otherwise null. */
async function readPass(key, room, token, now) {
  const parts = token && token.length < 1000 ? token.split('.') : []
  if (parts.length !== 2) return null
  try {
    if (!(await crypto.subtle.verify('HMAC', key, bytes(parts[1]), new TextEncoder().encode(parts[0])))) return null
    const pass = JSON.parse(new TextDecoder().decode(bytes(parts[0])))
    return pass.s === 'admitted' && pass.i === room && pass.exp > now ? pass : null
  } catch {
    return null
  }
}

/** Asks for data and not for a page, the way apps do. Browsers always ask for text/html when they open a page. */
const wantsData = (accept) => /\bjson\b/i.test(accept ?? '') && !/text\/html/i.test(accept)
const base64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const cookieValue = (header, name) => header?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1)

/**
 * One spelling for every way to write a path, so /Checkout, //checkout and /%63heckout are protected too.
 * Servers disagree about a hidden /../, so there is a second one with it worked out.
 */
function spellings(path) {
  try {
    path = decodeURIComponent(path)
  } catch {
    // Not valid text: compared as it is.
  }
  const plain = path.replace(/[/\\]+/g, '/').toLowerCase()
  const parts = []
  for (const part of plain.split('/').slice(1)) {
    if (part === '..') parts.pop()
    else if (part !== '.') parts.push(part)
  }
  return [plain, `/${parts.join('/')}`]
}

/** '/checkout/*' covers /checkout, /checkout/ and everything below. '/checkout' covers the first two. */
function pattern(text) {
  const parts = spellings(text)[0].replace(/\/\*$/, '').replace(/(.)\/$/, '$1').split('*')
  const body = parts.map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${body}${text.endsWith('/*') ? '(/.*)?' : '/?'}$`, 's')
}
