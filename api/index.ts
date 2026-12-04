import type { IncomingMessage, ServerResponse } from 'node:http';
import { handler } from '../src/server.js';

export default async function vercelHandler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const parsed = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);

    if (parsed.pathname.startsWith('/stream/')) {
      const q = (parsed.searchParams.get('quality') || '').toUpperCase();
      if (!q || q === 'HI_RES_LOSSLESS' || q === 'HI_RES' || q === 'FLAC') {
        parsed.searchParams.set('quality', 'LOSSLESS');
        req.url = `${parsed.pathname}${parsed.search}`;
      }
    }
  } catch {
    // Keep original req.url if parsing fails
  }

  await handler(req, res);
}
