import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

// Speak CDP over Chrome's private pipe. The process and its temporary profile belong to this test.
export async function openChrome(binary: string) {
  const profile = await mkdtemp(join(tmpdir(), 'run-geometry-'));
  const child = spawn(binary, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  });
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  type Reply = { id: number; result?: unknown; error?: { message: string } };
  const waiting = new Map<number, (reply: Reply) => void>();
  let loaded: ((sessionId?: string) => void) | undefined;
  const rejectPending = (message: string) => {
    for (const [id, deliver] of waiting) deliver({ id, error: { message } });
    waiting.clear();
  };
  child.on('error', (error) => rejectPending(error.message));
  child.on('close', () => rejectPending('Chrome exited'));
  input.on('error', (error) => rejectPending(error.message));
  let buffer = '';
  output.setEncoding('utf8').on('data', (chunk: string) => {
    const messages = (buffer + chunk).split('\0');
    buffer = messages.pop() ?? '';
    for (const message of messages) {
      const reply = JSON.parse(message) as Reply & { method?: string; sessionId?: string };
      if (reply.method === 'Page.loadEventFired') loaded?.(reply.sessionId);
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });
  let id = 0;
  function send<T = unknown>(method: string, params = {}, sessionId?: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const seq = ++id;
      const timer = setTimeout(() => {
        waiting.delete(seq);
        reject(new Error(`Chrome timed out on ${method}`));
      }, 5000);
      waiting.set(seq, (reply) => {
        clearTimeout(timer);
        if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
        else resolve(reply.result as T);
      });
      input.write(`${JSON.stringify({ id: seq, method, params, sessionId })}\0`);
    });
  }
  return {
    send,
    async navigate(url: string, sessionId: string) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const load = new Promise<void>((resolve, reject) => {
        loaded = (id) => {
          if (id === sessionId) resolve();
        };
        timer = setTimeout(() => reject(new Error('Chrome did not load the fixture page')), 5000);
      });
      try {
        await Promise.all([send('Page.navigate', { url }, sessionId), load]);
      } finally {
        clearTimeout(timer);
        loaded = undefined;
      }
    },
    async close() {
      child.kill();
      await closed;
      await rm(profile, { recursive: true, force: true });
    },
  };
}
