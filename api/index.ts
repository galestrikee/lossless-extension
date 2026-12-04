import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

// ==========================================
// 1. ACCESS CONTROL & DAILY LIMIT SETTINGS
// ==========================================
const ADMIN_PATH = '/my-vip-99';        // YOUR private Server URL path
const FRIEND_PATH = '/friend-pass-01';  // YOUR FRIEND'S Server URL path
const FRIEND_DAILY_SONG_LIMIT = 45;     // <-- CHANGE FRIEND'S DAILY SONG LIMIT HERE
const SAAVN_UPSTREAM = (process.env.SAAVN_UPSTREAM || 'https://msccc.songlefang44.workers.dev').replace(/\/+$/, '');

let currentDay = new Date().toISOString().slice(0, 10);
let friendDailyStreams = 0;

// In-memory cache mapping track IDs from /search -> "Title Artist" for fallback lookup
const trackTitleCache = new Map<string, string>();

function extractTrackList(payload: any): any[] {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.tracks)) return payload.tracks;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function cacheTrackTitles(items: any[]) {
  for (const item of items) {
    if (!item?.id) continue;
    const title = item.title || item.name || '';
    const artist =
      typeof item.artist === 'string'
        ? item.artist
        : Array.isArray(item.artists)
        ? item.artists.map((a: any) => a?.name || a).join(' ')
        : item.artist?.name || '';
    const combined = `${title} ${artist}`.trim();
    if (combined) {
      trackTitleCache.set(String(item.id), combined);
      if (trackTitleCache.size > 1000) {
        const oldestKey = trackTitleCache.keys().next().value;
        if (oldestKey) trackTitleCache.delete(oldestKey);
      }
    }
  }
}

async function trySaavnFallback(
  res: ServerResponse,
  trackId: string,
  parsed: URL
): Promise<boolean> {
  if (!SAAVN_UPSTREAM || res.headersSent || res.writableEnded) {
    return false;
  }

  try {
    let targetStreamUrl = '';

    if (trackId.startsWith('saavn_')) {
      const realId = trackId.replace(/^saavn_/, '');
      targetStreamUrl = `${SAAVN_UPSTREAM}/stream/${encodeURIComponent(realId)}${parsed.search}`;
    } else {
      const query = (
        parsed.searchParams.get('title') ||
        parsed.searchParams.get('q') ||
        parsed.searchParams.get('query') ||
        trackTitleCache.get(trackId) ||
        ''
      ).trim();

      if (!query) return false;

      const searchRes = await fetch(
        `${SAAVN_UPSTREAM}/search?q=${encodeURIComponent(query)}`
      );
      if (!searchRes.ok) return false;

      const rawJson = await searchRes.json();
      const matches = extractTrackList(rawJson);
      const firstMatch = matches[0];
      if (!firstMatch?.id) return false;

      targetStreamUrl = `${SAAVN_UPSTREAM}/stream/${encodeURIComponent(String(firstMatch.id))}`;
    }

    const saavnRes = await fetch(targetStreamUrl);
    if (!saavnRes.ok) return false;

    const body = await saavnRes.text();
    res.statusCode = saavnRes.status;
    res.setHeader(
      'Content-Type',
      saavnRes.headers.get('content-type') || 'application/json; charset=utf-8'
    );
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'localhost';
  const rawParsed = new URL(req.url || '/', `https://${host}`);
  const today = new Date().toISOString().slice(0, 10);

  if (today !== currentDay) {
    currentDay = today;
    friendDailyStreams = 0;
  }

  let cleanPathname = rawParsed.pathname;
  let isFriend = false;

  if (cleanPathname === ADMIN_PATH || cleanPathname.startsWith(`${ADMIN_PATH}/`)) {
    cleanPathname = cleanPathname.slice(ADMIN_PATH.length) || '/';
  } else if (cleanPathname === FRIEND_PATH || cleanPathname.startsWith(`${FRIEND_PATH}/`)) {
    cleanPathname = cleanPathname.slice(FRIEND_PATH.length) || '/';
    isFriend = true;
  } else {
    res.writeHead(403, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({ error: 'Private Lossless Node: Valid access path required.' }));
    return;
  }

  if (isFriend && cleanPathname.startsWith('/stream/')) {
    if (friendDailyStreams >= FRIEND_DAILY_SONG_LIMIT) {
      res.writeHead(429, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(
        JSON.stringify({
          error: `Daily limit of ${FRIEND_DAILY_SONG_LIMIT} songs reached. Resets tomorrow.`,
        })
      );
      return;
    }
    friendDailyStreams++;
  }

  rawParsed.pathname = cleanPathname;
  req.url = `${rawParsed.pathname}${rawParsed.search}`;
  const parsed = rawParsed;

  // 2. Intercept /search response so we can cache track ID -> Title/Artist for fallback
  if (parsed.pathname === '/search') {
    const q = (
      parsed.searchParams.get('q') ||
      parsed.searchParams.get('query') ||
      parsed.searchParams.get('term') ||
      ''
    ).trim();

    if (!q) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      res.end('[]');
      return;
    }

    if (!parsed.searchParams.get('q')) {
      parsed.searchParams.set('q', q);
      req.url = `${parsed.pathname}${parsed.search}`;
    }

    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    (res as any).write = (chunk: any, ...args: any[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return origWrite(chunk, ...args);
    };

    (res as any).end = (chunk: any, ...args: any[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      try {
        const fullText = Buffer.concat(chunks).toString('utf8');
        const json = JSON.parse(fullText);
        cacheTrackTitles(extractTrackList(json));
      } catch {
        // Ignore non-JSON search responses
      }
      return origEnd(chunk, ...args);
    };

    await handler(req, res);
    return;
  }

  // 3. For /stream/ requests: try HI_RES_LOSSLESS -> LOSSLESS -> Saavn fallback
  if (parsed.pathname.startsWith('/stream/')) {
    const trackId = parsed.pathname.replace(/^\/stream\//, '');
    const requestedQuality = (parsed.searchParams.get('quality') || '').toUpperCase();

    if (trackId.startsWith('saavn_')) {
      const handled = await trySaavnFallback(res, trackId, parsed);
      if (handled) return;
    }

    let interceptedError = false;
    const origWriteHead = res.writeHead.bind(res);
    const origEnd = res.end.bind(res);

    // Intercept 400/404/500 errors from handler(req, res) before headers are committed
    (res as any).writeHead = (statusCode: number, ...args: any[]) => {
      if (statusCode >= 400) {
        interceptedError = true;
        return res;
      }
      return origWriteHead(statusCode, ...args);
    };

    (res as any).end = (...args: any[]) => {
      if (interceptedError) {
        return res;
      }
      return origEnd(...args);
    };

    await handler(req, res);

    // If HI_RES_LOSSLESS failed with an error, retry once with 16-bit LOSSLESS
    if (interceptedError && requestedQuality !== 'LOSSLESS' && !res.headersSent) {
      interceptedError = false;
      parsed.searchParams.set('quality', 'LOSSLESS');
      req.url = `${parsed.pathname}${parsed.search}`;
      res.statusCode = 200;
      await handler(req, res);
    }

    // Restore original methods
    res.writeHead = origWriteHead;
    res.end = origEnd;

    // If lossless still failed, automatically fall back to SAAVN_UPSTREAM using cached title
    if (interceptedError && !res.headersSent) {
      const fallbackOk = await trySaavnFallback(res, trackId, parsed);
      if (!fallbackOk) {
        origWriteHead(404, {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
        });
        origEnd(JSON.stringify({ error: 'Stream unavailable on both Lossless and Saavn.' }));
      }
    }
    return;
  }

  await handler(req, res);
}
