import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

// ==========================================
// 1. ACCESS CONTROL & DAILY LIMIT SETTINGS
// ==========================================
const ADMIN_PATH = '/my-vip-99';        // YOUR private Server URL path
const FRIEND_PATH = '/friend-pass-01';  // YOUR FRIEND'S Server URL path
const FRIEND_DAILY_SONG_LIMIT = 25;     // <-- CHANGE FRIEND'S DAILY SONG LIMIT HERE

let currentDay = new Date().toISOString().slice(0, 10);
let friendDailyStreams = 0;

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

  // 3. For /stream/ requests: try HI_RES_LOSSLESS first; if server returns 400, auto-retry with LOSSLESS
  if (parsed.pathname.startsWith('/stream/')) {
    const requestedQuality = (parsed.searchParams.get('quality') || '').toUpperCase();

    if (requestedQuality !== 'LOSSLESS') {
      let intercepted400 = false;
      const origWriteHead = res.writeHead.bind(res);
      const origEnd = res.end.bind(res);

      // Temporarily intercept writeHead/end to catch a 400 before sending it to LastWave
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

      // If the upstream rejected HI_RES_LOSSLESS with 400, immediately retry with 16-bit LOSSLESS
      if (intercepted400 && !res.headersSent) {
        parsed.searchParams.set('quality', 'LOSSLESS');
        req.url = `${parsed.pathname}${parsed.search}`;
        res.statusCode = 200;
        await handler(req, res);
      }
      return;
    }
  }

  await handler(req, res);
}
