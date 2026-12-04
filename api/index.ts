import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'lossless-extension-rose-phi.vercel.app';
  const url = new URL(req.url || '/', `https://${host}`);

  // Fix 400 Bad Request when LastWave sends /search with ?query= or empty probe
  if (url.pathname === '/search') {
    const q = url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('term');
    if (!q || !q.trim()) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, s-maxage=3600',
      });
      res.end(JSON.stringify([]));
      return;
    }
    url.searchParams.set('q', q.trim());
    req.url = `${url.pathname}${url.search}`;
  }

  // Cache /manifest.json and /search on Vercel's Mumbai edge for instant responses
  if (url.pathname === '/manifest.json' || url.pathname === '/search') {
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=86400');
  }

  await handler(req, res);
}
