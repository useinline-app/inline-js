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
/** With a Shield, how long the room's state is reused for people who were let in, in ms. */
const CALM = 60_000
/** and how long the page for who opens too many is reused, in ms. */
const KEEP = 300_000
/** With a Shield: how many times the pages of one visitor a network can open, and how much data a page can ask for. */
const NETWORK = 10
const DATA = 20
/** How long timings are added up before the room hears them, in ms. */
const TELL_AFTER = 5000
const SLOW_DOWN = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>You opened a lot of pages</title><style>:root{color-scheme:light dark}body{font:17px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0;padding:24px;text-align:center}</style><h1>You opened a lot of pages</h1><p>Wait a minute, and then load this page again.</p></html>'

/**
 * Checks one request. Answers with a Response to send instead of your page, or null to go on.
 *
 * With guard.timed(request, () => fetch(request), ctx) in place of fetch(request), it also tells your waiting room how
 * fast your site answers, so people are let in at a pace it can take. That comes with Inline Plus.
 */
export function createGuard(options) {
  // match: paths to protect. except: paths to leave alone. bypass(request): true lets a request through.
  // whenDown: 'open' lets new visitors through when the waiting room can't be reached, 'closed' holds them.
  // shield: true for a Shield. Only pages wait, known bots don't, and each visitor can open so many pages a minute.
  // limiters: on Cloudflare, an object with rate limits named LIMIT_30, LIMIT_60 and so on. Otherwise we count in here.
  const { room, secret, match = ['/*'], except = [], bypass, whenDown = 'open', shield = false, limiters } = options
  if (!/^[a-z0-9]{12}$/.test(room ?? '')) throw new Error('Inline: room is missing or wrong')
  if (!secret) throw new Error('Inline: secret is missing')
  // origin: your public address, for when request.url holds an internal one.
  const { origin } = options
  const queue = (options.queue ?? QUEUE).replace(/\/$/, '')
  const cookie = `inl_${room}`
  const on = match.map(pattern)
  const off = except.map(pattern)
  let key
  let known = { at: -Infinity, wait: true, pages: 0 }

  /** Whether the room makes people wait now, and how many pages they can open. Turned off or unreachable, nobody has to wait. */
  async function mustWait(fresh = FRESH) {
    if (Date.now() - known.at < fresh) return known.wait
    let wait = whenDown === 'closed'
    let { pages } = known
    try {
      const response = await fetch(`${queue}/r/${room}/status`, { signal: AbortSignal.timeout(PATIENCE) })
      if (response.ok) {
        const said = await response.json()
        wait = !['draft', 'ended'].includes(said.status)
        pages = said.pagesPerMin ?? 0
      } else console.error(`Inline: the waiting room ${room} answered ${response.status}`)
    } catch (e) {
      console.error(`Inline: can't reach the waiting room ${room}`, e)
    }
    known = { at: Date.now(), wait, pages }
    return wait
  }

  /* ---------- Shield ---------- */

  const bots = new Map()
  /** Anyone can say that they are Google, so Inline looks up whose address it is. */
  function isKnownBot(request, address) {
    if (!address || !/Google|bingbot|BingPreview|msnbot|adidxbot|Applebot|DuckDuckBot|Yandex|OAI-SearchBot|ChatGPT-User|Claude-(SearchBot|User)|PerplexityBot|Perplexity-User|DuckAssistBot|Pinterest|UptimeRobot/i.test(request.headers.get('User-Agent') ?? '')) return false
    const before = bots.get(address)
    if (before && Date.now() < before.until) return before.answer
    if (bots.size > 5000) bots.clear()
    const entry = { until: Date.now() + 60_000 }
    entry.answer = fetch(`${queue}/r/${room}/bot?address=${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(PATIENCE) })
      .then(async (response) => {
        if (!response.ok) return false
        const { bot } = await response.json()
        entry.until = Date.now() + 3_600_000
        return bot
      })
      .catch(() => false)
    bots.set(address, entry)
    return entry.answer
  }

  let minute = { at: 0, seen: new Map() }
  let stopped = 0
  let limitPage = { until: 0, html: SLOW_DOWN }
  /** What someone who opened too many pages sees. It has the look and the texts of the Shield, and a plain one takes its place when Inline can't be reached. */
  async function slowDown(isPage) {
    const headers = { 'Cache-Control': 'no-store', 'Retry-After': '60' }
    if (!isPage) return Response.json({ error: { code: 'too_many', message: 'Too many requests. Try again in a minute' } }, { status: 429, headers })
    if (Date.now() > limitPage.until) {
      // Others get the one from before meanwhile.
      limitPage = { ...limitPage, until: Date.now() + CALM }
      try {
        const response = await fetch(`${queue}/r/${room}/limit`, { signal: AbortSignal.timeout(PATIENCE) })
        if (response.ok) limitPage = { until: Date.now() + KEEP, html: await response.text() }
      } catch (e) {
        console.error(`Inline: can't get the page of the Shield ${room}`, e)
      }
    }
    return new Response(limitPage.html, { status: 429, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
  }
  async function isOver(key, most) {
    const limiter = limiters?.[`LIMIT_${most}`]
    if (limiter) return !(await limiter.limit({ key: `${room}:${key}` })).success
    const at = Math.floor(Date.now() / 60_000)
    if (minute.at !== at || minute.seen.size > 100_000) minute = { at, seen: new Map() }
    const times = (minute.seen.get(key) ?? 0) + 1
    minute.seen.set(key, times)
    return times > most
  }
  /** `held`: the signed part of their pass. Someone without one counts for their network. */
  async function tooMany(kind, held, network) {
    const { pages } = known
    if (!pages) return false
    const asks = []
    if (held) asks.push(isOver(`${kind}:${held}`, kind === 'page' ? pages : pages * DATA))
    // Without a pass, what says that it is data can be a scraper after a page.
    if (network && (kind === 'page' || !held)) asks.push(isOver(`network:${network}`, pages * NETWORK))
    return (await Promise.all(asks)).some(Boolean)
  }

  const protects = (path) => {
    const paths = spellings(path)
    return paths.some((p) => on.some((o) => o.test(p))) && !paths.every((p) => off.some((o) => o.test(p)))
  }
  const importKey = async () => (key ??= await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']))

  /** Requests at a Shield that said they are not for a page. Only the answer shows whether that is true. */
  const unsure = new WeakMap()

  // shared: the address may be of a proxy that many visitors come through, so nobody is stopped because of it.
  const guard = async (request, address = request.cf ? request.headers.get('CF-Connecting-IP') : null, shared = false) => {
    const url = new URL(request.url)
    if (!protects(url.pathname) || bypass?.(request)) return null

    await importKey()
    const now = Date.now() / 1000
    // An app sends its pass in a header, or 'none' when it doesn't have one yet.
    const app = request.headers.get('X-Inline-Pass')
    const held = (await readPass(key, room, app, now, shield)) ?? (await readPass(key, room, cookieValue(request.headers.get('Cookie'), cookie), now, shield))
    const handed = url.searchParams.get('inline_pass')
    let direct = null
    if (handed !== null) {
      // Back from the waiting room. The pass moves to a cookie, and out of the address so it isn't shared by accident.
      const pass = await readPass(key, room, handed, now, shield)
      const fresh = pass && pass.h > now
      url.searchParams.delete('inline_pass')
      // Link previews and other programs may not keep a cookie, and would go round and round. Every browser sends this header.
      if (shield && fresh && !held && !request.headers.has('Sec-Fetch-Mode')) direct = pass
      else if (fresh || held) {
        const clean = url.pathname.replace(/^\/{2,}/, '/') + url.search
        // Next.js only takes whole addresses here, and makes them relative itself.
        const headers = new Headers({ Location: 'nextUrl' in request ? new URL(clean, origin ?? url).href : clean, 'Cache-Control': 'no-store' })
        if (fresh) headers.append('Set-Cookie', `${cookie}=${handed}; Path=/; Max-Age=${Math.floor(pass.exp - now)}; HttpOnly; Secure; SameSite=Lax`)
        return new Response(null, { status: 303, headers })
      }
    }
    if (shield) {
      const kind = kindOf(request)
      const mine = held ?? direct
      if (kind === 'sent' || !(await mustWait(mine ? CALM : FRESH)) || (await isKnownBot(request, address))) return null
      const network = address && !shared ? networkOf(address) : null
      if (kind !== 'page') unsure.set(request, { held: mine?.signed, network })
      if (kind === 'file') return null
      if (mine || kind === 'data') {
        if (!(await tooMany(kind, mine?.signed, network))) return null
        stopped++
        return slowDown(kind === 'page')
      }
    } else if (held || !(await mustWait())) return null

    // Everyone comes by a Shield, so who doesn't have to wait goes straight back and sees no waiting room.
    const line = `${queue}/r/${room}${shield ? '/go' : ''}?return=${encodeURIComponent(origin ? new URL(url.pathname.replace(/^\/{2,}/, '/') + url.search, origin).href : url.href)}`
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
      const said = base64(text.encode(JSON.stringify({ s: 'timings', i: room, at: Math.floor(Date.now() / 1000), times: mine.times, failed: mine.failed, ...(stopped && { stopped }) })))
      stopped = 0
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
    const claim = unsure.get(request)
    if (claim) {
      const response = await respond()
      if (!response.ok || !/^(text\/html|application\/xhtml)/i.test(response.headers.get('Content-Type') ?? '')) return response
      // A scraper can say that it asks for a picture or for data, and get a page.
      if (claim.held && !(await tooMany('page', claim.held, claim.network))) return response
      void response.body?.cancel()
      stopped++
      return claim.held ? slowDown(true) : Response.json({ error: { code: 'queue', message: 'Open this page in a browser first' } }, { status: 429, headers: { 'Cache-Control': 'no-store' } })
    }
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
  // address: gives the visitor's IP address. Without it, one network can open as many pages as it has visitors.
  const { origin, address = addressOf } = options
  const guard = createGuard(options)
  return (req, res, next) => {
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value)
    // Express cuts the path off req.url inside a router, so the whole one is read first.
    const path = (req.originalUrl ?? req.url).replace(/^\/{2,}/, '/')
    Promise.resolve()
      .then(() => new Request(new URL(path, origin ?? `https://${req.headers.host}`), { method: ['GET', 'HEAD'].includes(req.method) ? req.method : 'POST', headers }))
      .then(async (request) => {
        const response = await guard(request, address(req) ?? null, !options.address)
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

/** Who is at the other end. A proxy next to this server adds that at the end of X-Forwarded-For, and visitors can only write what is before it. */
function addressOf(req) {
  const near = (req.socket?.remoteAddress ?? '').replace(/^::ffff:/i, '')
  const inside = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd])/i.test(near)
  return inside ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() || null : near || null
}

/** Many visitors can share a network: all of an IPv4 address, or the half of an IPv6 address that a provider gives out. */
function networkOf(address) {
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, '')
  if (!plain.includes(':')) return plain
  const [before, after = ''] = plain.toLowerCase().split('::')
  const [start, end] = [before, after].map((part) => part.split(':').filter(Boolean))
  return [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end].slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')
}

/** What a request is for. Messages from other services and what pages load never wait at a Shield. */
function kindOf({ method, url, headers }) {
  if (!['GET', 'HEAD'].includes(method) || headers.has('Upgrade')) return 'sent'
  if (/\.(avif|bmp|gif|ico|jpe?g|png|svg|webp|css|m?js|eot|otf|ttf|woff2?)$/i.test(new URL(url).pathname)) return 'file'
  const mode = headers.get('Sec-Fetch-Mode')
  if (mode) return mode === 'navigate' ? 'page' : 'data'
  return /html|\*\/\*/i.test(headers.get('Accept') ?? '*/*') ? 'page' : 'data'
}

/** The pass if it is genuine, for this room and not over, otherwise null. While a Shield is off, it hands out short ones of another kind. */
async function readPass(key, room, token, now, shield) {
  const parts = token && token.length < 1000 ? token.split('.') : []
  if (parts.length !== 2) return null
  try {
    if (!(await crypto.subtle.verify('HMAC', key, bytes(parts[1]), new TextEncoder().encode(parts[0])))) return null
    const pass = JSON.parse(new TextDecoder().decode(bytes(parts[0])))
    const good = pass.s === 'admitted' || (shield && pass.s === 'off' && pass.o > now)
    return good && pass.i === room && pass.exp > now ? { ...pass, signed: parts[0] } : null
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
