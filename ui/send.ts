// Sends one lab event to the Mac. A beacon survives the page being replaced by the next test; its
// body goes as text/plain, so the server's CSRF check sees the page's own origin.
import type { LabEvent } from './events.ts';

export const send = (event: LabEvent): void => {
  navigator.sendBeacon('/events', JSON.stringify(event));
};

export const debug = (src: string, line: string, test?: string): void =>
  send(test ? { type: 'debug', src, test, line } : { type: 'debug', src, line });
