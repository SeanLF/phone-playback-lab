// Free the video's player when a test is over. WebKit keeps a media element's player until garbage
// collection, and Safari on the iPhone presents only one video at a time (round conc1), so a previous
// test's player left alive may be the one Safari keeps (#29). Pausing, dropping src and calling load()
// releases it at once. Runs after the test's timings are recorded, so it can't change them.
export function releaseVideo(v: HTMLVideoElement): void {
  v.pause();
  v.removeAttribute('src');
  v.load();
}

// Release on test end and, in case the shell navigates away first, when the page is hidden.
export function releaseOnExit(v: HTMLVideoElement): () => void {
  const release = () => releaseVideo(v);
  addEventListener('pagehide', release, { once: true });
  return release;
}
