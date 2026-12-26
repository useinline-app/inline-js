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
  /** Where waiting rooms are */
  queue?: string
}

export interface Guard {
  /** Checks one request. Answers with a Response to send instead of your page, or null to go on. */
  (request: Request): Promise<Response | null>
  /**
   * Gives back what `respond` answers, and tells your waiting room every few seconds how fast your site is, so people are let in at a pace it can take.
   * That comes with advanced usage. On Cloudflare Workers, also give it `ctx`.
   */
  timed<R extends Response>(request: Request, respond: () => R | Promise<R>, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<R>
}

export function createGuard(options: Options): Guard

/** For Express, Connect and plain Node servers. It also tells your waiting room how fast your pages are, which comes with advanced usage. */
export function nodeGuard(options: Options): (req: any, res: any, next: (error?: unknown) => void) => void
