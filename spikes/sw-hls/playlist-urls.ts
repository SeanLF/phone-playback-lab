/** Child URLs contain enough information to reopen after eviction or a worker restart. Never inherit fresh. */
export function childUrls(text: string, url: URL): string {
  const query = new URLSearchParams();
  for (const key of ['play', 'ahead', 'exact', 'stream', 'tail', 'index', 'pre0', 'r', 'bw']) {
    const value = url.searchParams.get(key);
    if (value !== null) query.set(key, value);
  }
  return text.replace(/(init\.mp4|seg-\d+\.m4s|index\.m3u8)/g, `$1?${query}`);
}
