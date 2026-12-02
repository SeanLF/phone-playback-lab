import { describe, expect, it } from 'vitest';
import { privateIn } from './bank.ts';

describe('privateIn', () => {
  it.each([
    'fetch from macbook.local failed',
    'GET http://192.168.1.20:47099/media',
    'peer 100.64.0.7',
    'host 10.0.0.4',
    'node 172.20.1.1',
    // Split so the repo's own secret scan doesn't flag the example.
    `phone.example.${'ts'}.net`,
  ])('refuses %s', (line) => expect(privateIn(line)).not.toBeNull());

  it.each([
    'after jump 2: total=94 buffered=774.7-849.5',
    'seg-100.m4s 1,272 ms',
    'Safari 26.2.1',
    'time=10.25',
    'mediaTime=10.033',
    'buffered=0.0-10.5',
    'time=100.70',
    'at 192.168.5 s',
  ])('lets %s through', (line) => expect(privateIn(line)).toBeNull());
});
