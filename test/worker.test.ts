import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SQSEvent, SQSRecord } from 'aws-lambda';
import { createHandler, jobId, MAX_BYTES, type Result } from '../src/worker';
function record(id: string, version = 'v1', key = 'uploads/a+file.json'): SQSRecord {
  return { messageId: id, receiptHandle: '', body: JSON.stringify({ Records: [{ eventSource: 'aws:s3', eventName: 'ObjectCreated:Put', s3: { bucket: { name: 'lab' }, object: { key, versionId: version } } }] }), attributes: { ApproximateReceiveCount: '1', SentTimestamp: '0', SenderId: 's3', ApproximateFirstReceiveTimestamp: '0' }, messageAttributes: {}, md5OfBody: '', eventSource: 'aws:sqs', eventSourceARN: '', awsRegion: 'eu-west-2' };
}
function setup(read: (version: string) => Promise<string> = async () => '{"values":[10,20,-5]}') {
  const results = new Map<string, Result>();
  const handler = createHandler({ bucket: 'lab', read: job => read(job.version), async save(result) { if (results.has(result.id)) return false; results.set(result.id, result); return true; }, log() {} });
  return { handler, results };
}
const event = (...Records: SQSRecord[]): SQSEvent => ({ Records });
test('valid result decodes key and calculates summary', async () => { const { handler, results } = setup(); assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [] }); assert.deepEqual([...results.values()][0], { bucket: 'lab', key: 'uploads/a file.json', version: 'v1', id: jobId({ bucket: 'lab', key: 'uploads/a file.json', version: 'v1' }), status: 'completed', count: 3, sum: 25 }); });
test('invalid JSON, schema and oversized input are terminal recorded jobs', async () => { for (const text of ['{', '{"values":[]}', '{"values":["bad"]}', '{"values":[1],"extra":true}', ' '.repeat(MAX_BYTES + 1)]) { const { handler, results } = setup(async () => text); assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [] }); assert.equal([...results.values()][0]?.status, 'rejected'); } });
test('concurrent duplicate delivery stores one result; overwrite stores another', async () => { const { handler, results } = setup(); await Promise.all(Array.from({ length: 20 }, (_, i) => handler(event(record(String(i)))))); assert.equal(results.size, 1); await handler(event(record('overwrite', 'v2'))); assert.equal(results.size, 2); });
test('transient failure leaves no marker and retry succeeds', async () => { let attempts = 0; const { handler, results } = setup(async () => { if (++attempts === 1) throw new Error('S3 unavailable'); return '{"values":[1]}'; }); assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [{ itemIdentifier: 'a' }] }); assert.equal(results.size, 0); assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [] }); assert.equal(results.size, 1); });
test('mixed batch retries only transient member', async () => { const { handler, results } = setup(async v => { if (v === 'fail') throw new Error('temporary'); return v === 'reject' ? '{}' : '{"values":[2]}'; }); assert.deepEqual(await handler(event(record('a', 'ok'), record('b', 'reject'), record('c', 'fail'))), { batchItemFailures: [{ itemIdentifier: 'c' }] }); assert.equal(results.size, 2); });
test('malformed envelopes and foreign identity are retried; S3 test event acknowledged', async () => { const { handler } = setup(); for (const body of ['{}', '{', record('a').body.replace('"lab"', '"foreign"'), record('a').body.replace('v1', 'null')]) { assert.equal((await handler(event({ ...record('a'), body }))).batchItemFailures.length, 1); } assert.deepEqual(await handler(event({ ...record('a'), body: JSON.stringify({ Service: 'Amazon S3', Event: 's3:TestEvent', Bucket: 'lab' }) })), { batchItemFailures: [] }); });
test('persistence outage is retryable', async () => { const handler = createHandler({ bucket: 'lab', read: async () => '{}', save: async () => { throw new Error('DynamoDB unavailable'); }, log() {} }); assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [{ itemIdentifier: 'a' }] }); });
test('ambiguous commit failure retries without replacing stored outcome', async () => {
 const results = new Map<string, Result>(); let first = true;
 const handler = createHandler({ bucket: 'lab', read: async () => '{"values":[7]}', async save(result) { if (results.has(result.id)) return false; results.set(result.id, result); if (first) { first = false; throw new Error('response lost after commit'); } return true; }, log() {} });
 assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [{ itemIdentifier: 'a' }] });
 assert.deepEqual(await handler(event(record('a'))), { batchItemFailures: [] });
 assert.equal(results.size, 1); assert.equal([...results.values()][0]?.sum, 7);
});
