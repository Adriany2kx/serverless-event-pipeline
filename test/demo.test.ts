import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, UpdateCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { createDemoStore, DemoFull, DEMO_LIMIT, QUOTA_ID } from '../src/demo-store';
import { MAX_BYTES } from '../src/worker';
test('concurrent demo uploads admit only five and validate quota condition', async () => {
 let used = 0; let uploads = 0;
 try {
  mock.method(DynamoDBDocumentClient.prototype, 'send', async (command: unknown) => {
   assert.ok(command instanceof UpdateCommand);
   assert.equal(command.input.ConditionExpression, 'attribute_not_exists(#used) OR #used < :limit');
   assert.equal(command.input.UpdateExpression, 'ADD #used :one');
   assert.deepEqual(command.input.ExpressionAttributeValues, { ':one': 1, ':limit': 5 });
   assert.deepEqual(command.input.Key, { id: QUOTA_ID });
   if (used >= DEMO_LIMIT) throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
   used++; return {};
  });
  mock.method(S3Client.prototype, 'send', async (command: unknown) => {
   assert.ok(command instanceof PutObjectCommand);
   assert.equal(command.input.Bucket, 'lab'); assert.match(command.input.Key ?? '', /^uploads\/demo\/[a-f0-9-]+\.json$/);
   uploads++; return { VersionId: 'v1' };
  });
  const store = createDemoStore('lab', 'results');
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => store.upload('{"values":[1]}')));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 5);
  for (const result of results) if (result.status === 'rejected') assert.ok(result.reason instanceof DemoFull);
  assert.equal(uploads, 5); assert.equal(used, 5);
  await assert.rejects(store.upload('x'.repeat(MAX_BYTES + 1)), RangeError);
  assert.equal(used, 5);
 } finally { mock.restoreAll(); }
});
test('quota reads are consistent, results hide non-demo records, invalid IDs do not read', async () => {
 let calls = 0;
 try {
  mock.method(DynamoDBDocumentClient.prototype, 'send', async (command: unknown) => {
   assert.ok(command instanceof GetCommand); assert.equal(command.input.ConsistentRead, true); calls++;
   return command.input.Key?.id === QUOTA_ID ? { Item: { used: 2 } } : { Item: { key: 'uploads/private.json', status: 'completed', sum: 99 } };
  });
  const store = createDemoStore('lab', 'results'); assert.equal(await store.remaining(), 3);
  assert.deepEqual(await store.result('a'.repeat(64)), { status: 'pending' });
  await assert.rejects(store.result('../demo-quota'), RangeError); assert.equal(calls, 2);
 } finally { mock.restoreAll(); }
});
test('failed upload keeps its consumed try and cannot silently refund', async () => {
 let used = 0;
 try {
  mock.method(DynamoDBDocumentClient.prototype, 'send', async () => { used++; return {}; });
  mock.method(S3Client.prototype, 'send', async () => { throw new Error('S3 unavailable'); });
  await assert.rejects(createDemoStore('lab', 'results').upload('{}'), /S3 unavailable/); assert.equal(used, 1);
 } finally { mock.restoreAll(); }
});
test('HTTP boundary rejects cross-origin, wrong content type and oversize requests before AWS calls', async () => {
 process.env.BUCKET_NAME = 'lab'; process.env.TABLE_NAME = 'results';
 const { handler } = await import('../src/demo-handler.js');
 const event = {
  version: '2.0', routeKey: '$default', rawPath: '/api/upload', rawQueryString: '', headers: { 'content-type': 'application/json', origin: 'https://demo.example' }, requestContext: { accountId: '', apiId: '', domainName: 'demo.example', domainPrefix: 'demo', http: { method: 'POST', path: '/api/upload', protocol: 'HTTP/1.1', sourceIp: '', userAgent: '' }, requestId: '', routeKey: '$default', stage: '$default', time: '', timeEpoch: 0 }, body: '{}', isBase64Encoded: false,
 } satisfies import('aws-lambda').APIGatewayProxyEventV2;
 try {
  mock.method(DynamoDBDocumentClient.prototype, 'send', async () => { throw new Error('Must not call DynamoDB'); });
  assert.equal((await handler({ ...event, headers: { ...event.headers, origin: 'https://foreign.example' } })).statusCode, 403);
  assert.equal((await handler({ ...event, headers: { ...event.headers, 'content-type': 'text/plain' } })).statusCode, 415);
  assert.equal((await handler({ ...event, body: 'x'.repeat(MAX_BYTES + 1) })).statusCode, 400);
  assert.equal((await handler({ ...event, rawPath: '/api/jobs/invalid', requestContext: { ...event.requestContext, http: { ...event.requestContext.http, method: 'GET' } } })).statusCode, 400);
  mock.restoreAll();
  mock.method(DynamoDBDocumentClient.prototype, 'send', async () => { throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' }); });
  const full = await handler(event); assert.equal(full.statusCode, 429); assert.match(full.body ?? '', /all five tries/);
 } finally { mock.restoreAll(); }
});
