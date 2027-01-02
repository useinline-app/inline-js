# @useinline/events

Sends what happens on your server, such as an order or a sign-up, to one log in [Inline](https://useinline.app). Read it with the API, or ask your AI assistant. You don't need a waiting room.

Works in Next.js, Node 20 and newer, Cloudflare Workers, Deno and Bun. No dependencies.

```sh
npm install @useinline/events
```

```js
import { createEvents } from '@useinline/events'

const inline = createEvents(process.env.INLINE_KEY)

inline.send('order.paid', {
  title: 'New order',
  details: { total: 49, currency: 'EUR' },
  id: 'order-1042',
})
```

The key is an API key from your dashboard. Keep it on your server.

`send` never throws, and tries again when Inline can't be reached. The event is only there once.

## Next.js

```ts
// lib/inline.ts
import { createEvents } from '@useinline/events'

export const inline = createEvents(process.env.INLINE_KEY)
```

```ts
// app/api/orders/route.ts
import { after } from 'next/server'
import { inline } from '@/lib/inline'

export async function POST(request: Request) {
  const order = await request.json()
  // Your own code saves the order here.
  after(() => inline.send('order.paid', { title: 'New order', id: order.id }))
  return Response.json({ ok: true })
}
```

`after` sends the event once your answer is out, so nobody waits for it. It works the same in a server action.

## Cloudflare Workers

```js
ctx.waitUntil(inline.send('order.paid', { title: 'New order' }))
```

## Options

| Option | Meaning |
| --- | --- |
| `title` | What happened, in a few words. The name of the event, if left out |
| `text` | More about it |
| `details` | Up to 20 values of your own |
| `link` | An https address that belongs to the event |
| `id` | Your own id. Sending the same one again changes nothing |

Leave out personal data, such as names and email addresses. Limits and more are in the [guide](https://useinline.app/docs/events).
