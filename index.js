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

/**
 * Checks one request. Answers with a Response to send instead of your page, or null to go on.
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

  return async (request) => {
    const url = new URL(request.url)
    const paths = spellings(url.pathname)
    if (!paths.some((path) => on.some((p) => p.test(path))) || paths.every((path) => off.some((p) => p.test(path))) || bypass?.(request)) return null

    key ??= await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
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
      .then(() => guard(new Request(new URL(path, origin ?? `https://${req.headers.host}`), { headers })))
      .then(async (response) => {
        if (!response) return next()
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
