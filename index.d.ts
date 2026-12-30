export interface Options {
  /** Your waiting room's ID */
  room: string
  /** Your waiting room's secret. Keep it on your server */
  secret: string
  /** Paths to protect, such as '/checkout/*'. Everything, if left out */
  match?: string[]
  /** Paths to leave alone, such as '/health' or '/assets/*' */
  except?: string[]
  /** Return true to let a request through, for your own monitoring */
  bypass?: (request: Request) => boolean
  /** When the waiting room can't be reached: let new visitors through ('open', the standard) or hold them ('closed') */
  whenDown?: 'open' | 'closed'
  /** Your public address, such as 'https://shop.example.com'. Needed when a proxy in front of your server changes the address it sees, as with Next.js on your own server */
  origin?: string
  /** True for a Shield, which covers a whole site. Only pages wait, known bots are let through, and each visitor can open as many pages a minute as you chose in the dashboard */
  shield?: boolean
  /** With `shield`, on Cloudflare Workers: `env`, with rate limits named LIMIT_30, LIMIT_60 and so on. Without them each server counts by itself */
  limiters?: Record<string, any>
  /** Where waiting rooms are */
  queue?: string
}

export interface Guard {
  /** Checks one request. Answers with a Response to send instead of your page, or null to go on. With `shield`, `address` is the visitor's IP address, which we find ourselves on Cloudflare. */
  (request: Request, address?: string | null): Promise<Response | null>
  /**
   * Gives back what `respond` answers, and tells your waiting room every few seconds how fast your site is, so people are let in at a pace it can take.
   * That comes with Inline Plus. On Cloudflare Workers, also give it `ctx`.
   */
  timed<R extends Response>(request: Request, respond: () => R | Promise<R>, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<R>
}

export function createGuard(options: Options): Guard

/** For Express, Connect and plain Node servers. It also tells your waiting room how fast your pages are, which comes with Inline Plus. `address` gives the visitor's IP address, such as `(req) => req.ip`. With it, a Shield also limits each network. */
export function nodeGuard(options: Options & { address?: (req: any) => string | null | undefined }): (req: any, res: any, next: (error?: unknown) => void) => void
