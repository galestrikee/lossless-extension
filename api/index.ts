import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'localhost';
  const parsed = new URL(req.url || '/', `https://${host}`);

  // 1. Handle empty or ?query= /search calls cleanly so they never return 400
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

  // 2. For /stream/ requests: try HI_RES_LOSSLESS first; if server returns 400, auto-retry with LOSSLESS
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
