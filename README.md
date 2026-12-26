# @useinline/guard

Keeps an [Inline](https://useinline.app) waiting room in front of your pages and APIs. Visitors without a pass go to the waiting room, and the ones who have waited come through. Passes are checked on your own server, so people who were let in are not slowed down.

Works in Cloudflare Workers, Next.js, Node 20 and newer, Deno and Bun. No dependencies.

```sh
npm install @useinline/guard
```

You need your waiting room's ID and secret, from its Developers tab in the dashboard. Keep the secret on your server.

## Express and other Node servers

```js
import express from 'express'
import { nodeGuard } from '@useinline/guard'

const app = express()
app.use(nodeGuard({ room: 'YOUR_ID', secret: process.env.INLINE_SECRET, match: ['/checkout/*'] }))
```

Behind a proxy that changes the `Host` header, add your public address: `origin: 'https://shop.example.com'`.

## Next.js

```js
// proxy.js. Before Next.js 16: middleware.js, with a function called middleware
import { NextResponse } from 'next/server'
import { createGuard } from '@useinline/guard'

const guard = createGuard({ room: 'YOUR_ID', secret: process.env.INLINE_SECRET, match: ['/checkout/*'] })

export async function proxy(request) {
  return (await guard(request)) ?? NextResponse.next()
}
```

On your own server, behind a proxy, add your public address: `origin: 'https://shop.example.com'`. Vercel doesn't need it.

## Cloudflare Workers

```js
import { createGuard } from '@useinline/guard'

let guard
export default {
  async fetch(request, env, ctx) {
    guard ??= createGuard({ room: 'YOUR_ID', secret: env.INLINE_SECRET, match: ['/checkout/*'] })
    return (await guard(request)) ?? guard.timed(request, () => fetch(request), ctx)
  },
}
```

## How fast your site answers

With advanced usage, people are also let in at a pace that follows how fast your pages are for real visitors. `nodeGuard` tells your waiting room by itself, every few seconds. With `createGuard`, answer with `guard.timed(request, respond, ctx)`, as in the Worker above. It counts protected pages only, and sends nothing about your visitors. A Next.js proxy can't see how fast your pages are. Add our [tag](https://useinline.app/docs/snippets) with `data-only="timings"` there.

## Options

| Option | Meaning |
| --- | --- |
| `room` | Your waiting room's ID |
| `secret` | Your waiting room's secret |
| `match` | Paths to protect. Everything, if left out |
| `except` | Paths to leave alone, such as `/health` or `/assets/*` |
| `bypass` | `(request) => boolean`. Return true to let a request through, for your own monitoring |
| `whenDown` | When the waiting room can't be reached: `'open'` lets new visitors through (the standard), `'closed'` holds them |
| `origin` | Your public address, for when a proxy in front of your server changes the one it sees |

More in the [guide](https://useinline.app/docs/snippets).
