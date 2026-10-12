import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { createDemoStore, DemoFull } from './demo-store';
import { MAX_BYTES } from './worker';
const bucket = process.env.BUCKET_NAME;
const table = process.env.TABLE_NAME;
if (!bucket || !table) throw new Error('Missing demo configuration');
const store = createDemoStore(bucket, table);
const assets = new Map([
  ['/', { type: 'text/html; charset=utf-8', file: 'index.html' }],
  ['/style.css', { type: 'text/css; charset=utf-8', file: 'style.css' }],
  ['/app.js', { type: 'text/javascript; charset=utf-8', file: 'app.js' }],
]);
function reply(statusCode: number, body: string, type = 'application/json'): APIGatewayProxyStructuredResultV2 {
  return { statusCode, body, headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", 'referrer-policy': 'no-referrer' } };
}
export async function handler(event: APIGatewayProxyEventV2) {
  try {
    const method = event.requestContext.http.method;
    const path = event.rawPath;
    const asset = assets.get(path);
    if (method === 'GET' && asset) return reply(200, readFileSync(join(__dirname, asset.file), 'utf8'), asset.type);
    if (method === 'GET' && path === '/api/tries') return reply(200, JSON.stringify({ remaining: await store.remaining() }));
    if (method === 'POST' && path === '/api/upload') {
      if (event.headers.origin && event.headers.origin !== `https://${event.requestContext.domainName}`) return reply(403, JSON.stringify({ error: 'Unexpected origin' }));
      if (!event.headers['content-type']?.startsWith('application/json')) return reply(415, JSON.stringify({ error: 'Send application/json' }));
      if ((event.body?.length ?? 0) > MAX_BYTES * 2) throw new RangeError('Maximum upload size is 64 KiB');
      const bytes = Buffer.from(event.body ?? '', event.isBase64Encoded ? 'base64' : 'utf8');
      if (bytes.length > MAX_BYTES) throw new RangeError('Maximum upload size is 64 KiB');
      let body: string;
      try { body = new TextDecoder('utf8', { fatal: true }).decode(bytes); } catch { throw new RangeError('Upload must be UTF-8'); }
      return reply(202, JSON.stringify({ id: await store.upload(body) }));
    }
    if (method === 'GET' && path.startsWith('/api/jobs/')) return reply(200, JSON.stringify(await store.result(path.slice('/api/jobs/'.length))));
    return reply(404, JSON.stringify({ error: 'Not found' }));
  } catch (error) {
    if (error instanceof DemoFull) return reply(429, JSON.stringify({ error: error.message }));
    if (error instanceof RangeError) return reply(400, JSON.stringify({ error: error.message }));
    console.error(JSON.stringify({ event: 'demoError', error: error instanceof Error ? error.name : 'UnknownError' }));
    return reply(503, JSON.stringify({ error: 'Unable to complete this request. If the upload started, it may have consumed a try.' }));
  }
}
