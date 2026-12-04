import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

// ==========================================
// 1. ACCESS CONTROL & DAILY LIMIT SETTINGS
// ==========================================
const ADMIN_PATH = '/my-vip-99';        // YOUR private Server URL path
const FRIEND_PATH = '/friend-pass-01';  // YOUR FRIEND'S Server URL path
const FRIEND_DAILY_SONG_LIMIT = 45;     // <-- CHANGE FRIEND'S DAILY SONG LIMIT HERE
const SAAVN_UPSTREAM = (process.env.SAAVN_UPSTREAM || '').replace(/\/+$/, '');

let currentDay = new Date().toISOString().slice(0, 10);
let friendDailyStreams = 0;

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
        ''
      ).trim();

      if (!query) return false;

      const searchRes = await fetch(
        `${SAAVN_UPSTREAM}/search?q=${encodeURIComponent(query)}`
      );
      if (!searchRes.ok) return false;

      const results: any = await searchRes.json();
      const firstMatch = Array.isArray(results) ? results[0] : results?.results?.[0];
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

  // Reset friend's daily stream counter automatically on a new UTC day
  if (today !== currentDay) {
    currentDay = today;
    friendDailyStreams = 0;
  }

  let cleanPathname = rawParsed.pathname;
  let isFriend = false;

  // Check if the request uses your Admin path or your Friend's path
  if (cleanPathname === ADMIN_PATH || cleanPathname.startsWith(`${ADMIN_PATH}/`)) {
    cleanPathname = cleanPathname.slice(ADMIN_PATH.length) || '/';
  } else if (cleanPathname === FRIEND_PATH || cleanPathname.startsWith(`${FRIEND_PATH}/`)) {
    cleanPathname = cleanPathname.slice(FRIEND_PATH.length) || '/';
    isFriend = true;
  } else {
    // Block root URL & any unauthorized paths
    res.writeHead(403, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({ error: 'Private Lossless Node: Valid access path required.' }));
    return;
  }

  // Enforce daily stream limit on your friend's path (counts /stream/ requests only)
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

  // Rebuild req.url without the secret path prefix so ../src/server.js sees normal routes
  rawParsed.pathname = cleanPathname;
  req.url = `${rawParsed.pathname}${rawParsed.search}`;
  const parsed = rawParsed;

  // 2. Handle empty or ?query= /search calls cleanly so they never return 400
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
  }

  // 3. For /stream/ requests: try HI_RES_LOSSLESS -> LOSSLESS -> optional Saavn fallback
  if (parsed.pathname.startsWith('/stream/')) {
    const trackId = parsed.pathname.replace(/^\/stream\//, '');
    const requestedQuality = (parsed.searchParams.get('quality') || '').toUpperCase();

    if (trackId.startsWith('saavn_')) {
      const handled = await trySaavnFallback(res, trackId, parsed);
      if (handled) return;
    }

    if (requestedQuality !== 'LOSSLESS') {
      let intercepted400 = false;
      const origWriteHead = res.writeHead.bind(res);
      const origEnd = res.end.bind(res);

      (res as any).writeHead = (statusCode: number, ...args: any[]) => {
        if (statusCode === 400) {
          intercepted400 = true;
          return res;
        }
        return origWriteHead(statusCode, ...args);
      };

      (res as any).end = (...args: any[]) => {
        if (intercepted400) {
          return res;
        }
        return origEnd(...args);
      };

      await handler(req, res);

      // Restore original response methods
      res.writeHead = origWriteHead;
      res.end = origEnd;

      // If HI_RES_LOSSLESS returned 400, retry with 16-bit LOSSLESS
      if (intercepted400 && !res.headersSent) {
        parsed.searchParams.set('quality', 'LOSSLESS');
        req.url = `${parsed.pathname}${parsed.search}`;
        res.statusCode = 200;
        await handler(req, res);
      }
    } else {
      await handler(req, res);
    }

    // If lossless still failed before sending headers, try Saavn fallback if configured
    if (!res.headersSent && res.statusCode >= 400) {
      await trySaavnFallback(res, trackId, parsed);
    }
    return;
  }

  await handler(req, res);
}
