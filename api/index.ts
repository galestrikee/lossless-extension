import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = req.headers.host || 'lossless-extension-rose-phi.vercel.app';
  const origin = `https://${host}`;
  const url = new URL(req.url || '/', origin);

  // Bridge LastWave's JioSaavn provider module requests to lossless-extension
  if (url.pathname === '/api/search/songs' || url.pathname === '/search/songs') {
    const q = url.searchParams.get('query') || url.searchParams.get('q') || '';
    if (!q.trim()) {
      sendJson(res, 400, { success: false, message: 'Missing query parameter' });
      return;
    }

    try {
      const searchRes = await fetch(
        `${origin}/search?q=${encodeURIComponent(q)}&quality=HI_RES_LOSSLESS`
      );
      const searchData: any = await searchRes.json();
      const items = Array.isArray(searchData) ? searchData : searchData.results || [];

      const results = items.slice(0, 10).map((item: any) => {
        const trackId = String(item.id);
        const streamUrl = `${origin}/stream/${encodeURIComponent(trackId)}?quality=HI_RES_LOSSLESS`;
        const artistName =
          typeof item.artist === 'string'
            ? item.artist
            : Array.isArray(item.artists)
              ? item.artists.map((a: any) => a.name || a).join(', ')
              : item.subtitle || '';

        return {
          id: trackId,
          name: item.title || item.name || q,
          duration: Math.round((item.durationMs || (item.duration ? item.duration * 1000 : 0)) / 1000),
          language: 'english',
          primaryArtists: artistName,
          artists: {
            primary: artistName ? [{ name: artistName }] : [],
          },
          image: item.artwork
            ? [
                { quality: '150x150', url: item.artwork },
                { quality: '500x500', url: item.artwork },
              ]
            : [],
          downloadUrl: [
            { quality: '96kbps', url: streamUrl },
            { quality: '160kbps', url: streamUrl },
            { quality: '320kbps', url: streamUrl },
          ],
        };
      });

      sendJson(res, 200, {
        success: true,
        data: {
          total: results.length,
          start: 1,
          results,
        },
      });
      return;
    } catch (err: any) {
      sendJson(res, 500, {
        success: false,
        message: err?.message || 'Bridge search failed',
      });
      return;
    }
  }

  await handler(req, res);
}
