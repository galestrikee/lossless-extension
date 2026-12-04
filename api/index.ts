import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

const ADMIN_PATH = '/my-vip-99';
const FRIEND_PATH = '/friend-pass-01';
const FRIEND_DAILY_SONG_LIMIT = 45;

let currentDay = new Date().toISOString().slice(0, 10);
let friendDailyStreams = 0;

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'localhost';
  const rawParsed = new URL(req.url || '/', `https://${host}`);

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

  // Normalize /search query params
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

  // For /stream/: intercept both writeHead(>=400) and res.statusCode >= 400, then retry as LOSSLESS
  if (parsed.pathname.startsWith('/stream/')) {
    const requestedQuality = (parsed.searchParams.get('quality') || '').toUpperCase();

    if (requestedQuality !== 'LOSSLESS') {
      let interceptedError = false;
      const origWriteHead = res.writeHead.bind(res);
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);

      (res as any).writeHead = (statusCode: number, ...args: any[]) => {
        if (statusCode >= 400) {
          interceptedError = true;
          return res;
        }
        return origWriteHead(statusCode, ...args);
      };

      (res as any).write = (...args: any[]) => {
        if (interceptedError || res.statusCode >= 400) {
          interceptedError = true;
          return true;
        }
        return origWrite(...args);
      };

      (res as any).end = (...args: any[]) => {
        if (interceptedError || res.statusCode >= 400) {
          interceptedError = true;
          return res;
        }
        return origEnd(...args);
      };

      await handler(req, res);

      // Restore original methods before retrying
      res.writeHead = origWriteHead;
      res.write = origWrite;
      res.end = origEnd;

      if (interceptedError && !res.headersSent) {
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
