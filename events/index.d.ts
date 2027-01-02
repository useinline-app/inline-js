export interface EventOptions {
  /** What happened, in a few words. The name of the event, if left out. Up to 120 characters. */
  title?: string
  /** More about it, up to 1,000 characters */
  text?: string
  /** Up to 20 values of your own */
  details?: Record<string, string | number | boolean>
  /** An https address that belongs to the event */
  link?: string
  /** Your own id for this event. Sending the same one again changes nothing. */
  id?: string
}

export interface InlineEvents {
  /**
   * Tells Inline that something happened. It never throws, and tries again when Inline can't be reached.
   * @param event a name such as `order.paid`: letters, digits, dots, dashes, colons and underscores
   * @returns whether Inline has the event
   */
  send(event: string, options?: EventOptions): Promise<boolean>
}

/** @param key your API key. Without one nothing is sent, and the console says so. */
export function createEvents(key: string | undefined, options?: { api?: string }): InlineEvents
