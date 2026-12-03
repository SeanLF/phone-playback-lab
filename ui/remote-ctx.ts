// What the remote's loader (ui/remote-loader.ts) and the app it runs (ui/remote-app.ts) say to each other.
// The loader never reloads: it holds the Start button and the screen wake lock, and swaps the app in place,
// so a change to the app costs no tap. Types and one constant only, so the loader stays small.

export type Screen = 'awake' | 'unguarded' | 'hidden';

// What the wake lock's last step says, for the app's pill.
export interface WakeNote {
  state: 'connected' | 'error';
  text: string;
}

export interface Ctx {
  // The remote's id (?id=, else phone or mac) and whether it is a desktop remote (no wake lock needed).
  id: string;
  desktop: boolean;
  // The hash of the loader's own built files; the app reports it with its own.
  shell: string;
  // Where the app mounts. The app clears everything it put there when it stops.
  slot: HTMLElement;
  wake: {
    // The first wake lock attempt, settled (granted or not).
    first: Promise<void>;
    note: () => WakeNote | null;
    // Calls fn at each later change of note; returns the unsubscribe.
    watch: (fn: (note: WakeNote) => void) => () => void;
  };
  // Tells the Mac whether the screen stays on (a screen event).
  tellScreen: () => void;
  // The app is ready to be seen: the loader's skeleton gives way. Calling it again does nothing.
  ready: () => void;
  // The server announced this app hash; the loader swaps to it if it isn't the one running.
  update: (hash: string) => void;
}

// start() mounts the app and returns the function that unmounts it: it closes everything start() opened,
// clears its timers, removes its listeners and its DOM.
export interface AppModule {
  // The hash of this app's built files (the loader compares it with the announced one).
  hash: string;
  start: (ctx: Ctx) => Promise<() => void>;
}

export const APP_HASH = /^[0-9a-f]{64}$/;
