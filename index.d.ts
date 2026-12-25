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

/** Checks one request. Answers with a Response to send instead of your page, or null to go on. */
export function createGuard(options: Options): (request: Request) => Promise<Response | null>

/** For Express, Connect and plain Node servers. */
export function nodeGuard(options: Options): (req: any, res: any, next: (error?: unknown) => void) => void
