import { describe, expect, it } from 'vitest';
import { releaseVideo } from './release-video.ts';

// The real check is on the phone (round diag10); this pins the order: pause, drop src, then load().
describe('releaseVideo', () => {
  it('pauses, drops the source, then reloads', () => {
    const calls: string[] = [];
    const v = {
      pause: () => calls.push('pause'),
      removeAttribute: (name: string) => calls.push(`remove ${name}`),
      load: () => calls.push('load'),
    } as unknown as HTMLVideoElement;
    releaseVideo(v);
    expect(calls).toEqual(['pause', 'remove src', 'load']);
  });
});
