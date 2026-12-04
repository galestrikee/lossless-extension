import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

// ==========================================
// 1. ACCESS CONTROL & DAILY LIMIT SETTINGS
// ==========================================
const ADMIN_PATH = '/my-vip-99';        // YOUR private Server URL path
const FRIEND_PATH = '/friend-pass-01';  // YOUR FRIEND'S Server URL path
const FRIEND_DAILY_SONG_LIMIT = 45;     // Friend's daily song limit

let currentDay = new Date().toISOString().slice(0, 10);
let friendDailyStreams = 0;

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'localhost';
  const rawParsed = new URL(req.url || '/', `https://${host}`);

  // Allow cron-job.org keep-warm ping without hitting 403
  if (rawParsed.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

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

  // 2. Cleanly normalize /search query params
  if (parsed.pathname === '/search') {
    const q = (
      parsed.searchParams.get('q') ||
      parsed.searchParams.get('query') ||
      parsed.searchParams.get('term') ||
      parsed.searchParams.get('s') ||
      parsed.searchParams.get('search') ||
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

    parsed.searchParams.set('q', q);
    req.url = `${parsed.pathname}${parsed.search}`;
    await handler(req, res);
    return;
  }

  // 3. For /stream/ requests: try HI_RES_LOSSLESS first, auto-retry with LOSSLESS on 400
  if (parsed.pathname.startsWith('/stream/')) {
    const requestedQuality = (parsed.searchParams.get('quality') || '').toUpperCase();

    if (requestedQuality !== 'LOSSLESS') {
      let intercepted400 = false;
      const origWriteHead = res.writeHead.bind(res);
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      (res as any).writeHead = (statusCode: number, ...args: any[]) => {
        if (statusCode === 400) {
          intercepted400 = true;
          return res;
        }
        return origWriteHead(statusCode, ...args);
      };

      (res as any).write = (...args: any[]) => {
        if (intercepted400) return true;
        return origWrite(...args);
      };

      (res as any).end = (...args: any[]) => {
        if (intercepted400) return res;
        return origEnd(...args);
      };

      await handler(req, res);

      // Restore original methods before retrying
      res.writeHead = origWriteHead;
      res.write = origWrite;
      res.end = origEnd;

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
