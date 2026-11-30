// Live lookups made from the browser, each with a static fallback.
//
// - Wikipedia REST summary API: sends CORS headers, so it works from GitHub Pages.
// - WALS (wals.info, a CLLD app) serves JSON for each language, but without CORS headers,
//   so browsers normally block it. We still try (it works when the page is served from a
//   proxy, or if WALS ever enables CORS) and otherwise use the bundled WALS CLDF data.

export interface WikiSummary {
  title: string;
  extract: string;
  url: string;
  thumbnail?: string;
}

const wikiCache = new Map<string, Promise<WikiSummary | null>>();

function withTimeout(ms: number): AbortSignal {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

export function wikipediaSummary(title: string): Promise<WikiSummary | null> {
  if (!title) return Promise.resolve(null);
  let p = wikiCache.get(title);
  if (!p) {
    p = fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}?redirect=true`, {
      signal: withTimeout(6000),
      headers: { Accept: 'application/json' },
    })
      .then(async (r) => {
        if (!r.ok) return null;
        const j = await r.json();
        return {
          title: j.title,
          extract: j.extract || '',
          url: j.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`,
          thumbnail: j.thumbnail?.source,
        } as WikiSummary;
      })
      .catch(() => null);
    wikiCache.set(title, p);
  }
  return p;
}

export interface WalsInfo {
  code: string;
  name?: string;
  genus: string;
  subfamily: string;
  family: string;
  macroarea?: string;
  url: string;
  live: boolean;
}

let walsLiveBlocked = false; // once CORS fails, don't keep trying in this session

export async function walsInfo(staticRow: [string, string, string, string] | undefined): Promise<WalsInfo | null> {
  if (!staticRow) return null;
  const [code, genus, subfamily, family] = staticRow;
  const url = `https://wals.info/languoid/lect/wals_code_${code}`;
  const fallback: WalsInfo = { code, genus, subfamily, family, url, live: false };
  if (walsLiveBlocked) return fallback;
  try {
    const r = await fetch(`${url}.json`, { signal: withTimeout(3500), mode: 'cors' });
    if (!r.ok) return fallback;
    const j = await r.json();
    return { ...fallback, name: j.name, macroarea: j.macroarea, live: true };
  } catch {
    walsLiveBlocked = true;
    return fallback;
  }
}
