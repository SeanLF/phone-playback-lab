// Safari's media log from the iPhone over USB: the console lines WebKit prints about each <video> element (its audio
// tracks, its decode errors). Start the bridge once, then the capture; stop it with Ctrl-C when the round ends.
//   uvx --from pymobiledevice3 pymobiledevice3 webinspector cdp --port 9333
//   node tools/media-log.ts runs/NAME.media.jsonl [PORT]          (PORT defaults to 9333)
// It attaches to the page whose URL path is /sws/remote.html, raises WebKit's media channel to verbose, and writes
// every Chrome-protocol message as one JSON line until SIGINT or SIGTERM. The file is replaced on each start.
// formats-report reads it back with --media-log.
import { createWriteStream } from 'node:fs';

const [out, portArg] = process.argv.slice(2);
if (!out) throw new Error('usage: node tools/media-log.ts runs/NAME.media.jsonl [PORT]');
const port = Number(portArg ?? 9333);

interface Target {
  url: string;
  webSocketDebuggerUrl?: string;
}

const list = await fetch(`http://127.0.0.1:${port}/json/list`).catch(() => {
  throw new Error(`no CDP bridge on port ${port}: start the pymobiledevice3 webinspector cdp command first`);
});
const remote = ((await list.json()) as Target[]).filter(
  (t) => URL.canParse(t.url) && new URL(t.url).pathname === '/sws/remote.html',
);
const target = remote[0];
if (!target?.webSocketDebuggerUrl) throw new Error('no page at /sws/remote.html: open the remote on the phone first');
if (remote.length > 1) console.error(`${remote.length} remote pages open; attaching to the first`);

const sink = createWriteStream(out);
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const send = (method: string, params: object = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));

ws.onopen = () => {
  send('Runtime.enable');
  send('Console.enable');
  send('Log.enable');
  // WebKit-only: raise the media channel. The bridge may refuse it; the console still shows the element lines.
  send('Console.setLoggingChannelLevel', { source: 'media', level: 'verbose' });
  console.error(`attached; writing ${out} (Ctrl-C to stop)`);
};
ws.onmessage = (m) => sink.write(`${String(m.data)}\n`);
ws.onerror = () => {
  console.error('the CDP connection failed');
  process.exitCode = 1;
  sink.end();
};
ws.onclose = () => {
  console.error('the page closed the CDP connection');
  sink.end();
};

const stop = () => {
  ws.onmessage = null;
  ws.close();
  sink.end(() => process.exit(0));
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
