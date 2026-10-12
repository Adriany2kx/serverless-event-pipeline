import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { SQSEvent } from 'aws-lambda';
import { MAX_BYTES } from '../src/worker';
test('SDK boundary bounds downloads, rejects empty/UTF8/oversize files and handles conditional conflicts', async () => {
 process.env.BUCKET_NAME = 'lab'; process.env.TABLE_NAME = 'results';
 const { handler } = await import('../src/handler.js');
 const event: SQSEvent = { Records: [{ messageId: 'a', receiptHandle: '', body: JSON.stringify({ Records: [{ eventSource: 'aws:s3', eventName: 'ObjectCreated:Put', s3: { bucket: { name: 'lab' }, object: { key: 'uploads/a.json', versionId: 'v1' } } }] }), attributes: { ApproximateReceiveCount: '1', SentTimestamp: '0', SenderId: '', ApproximateFirstReceiveTimestamp: '0' }, messageAttributes: {}, md5OfBody: '', eventSource: 'aws:sqs', eventSourceARN: '', awsRegion: 'eu-west-2' }] };
 try {
  for (const mode of ['valid', 'empty', 'utf8', 'large', 'conflict', 'outage']) {
   mock.method(S3Client.prototype, 'send', async (command: unknown) => {
    assert.ok(command instanceof GetObjectCommand);
    assert.deepEqual(command.input, { Bucket: 'lab', Key: 'uploads/a.json', VersionId: 'v1', Range: `bytes=0-${MAX_BYTES}` });
    if (mode === 'empty') throw Object.assign(new Error(), { name: 'InvalidRange' });
    return { Body: { transformToByteArray: async () => mode === 'utf8' ? Uint8Array.from([255]) : mode === 'large' ? new Uint8Array(MAX_BYTES + 1) : Buffer.from('{"values":[1]}') } };
   });
   mock.method(DynamoDBDocumentClient.prototype, 'send', async (command: unknown) => {
    assert.ok(command instanceof PutCommand);
    assert.equal(command.input.ConditionExpression, 'attribute_not_exists(id)');
    assert.equal(command.input.TableName, 'results');
    assert.equal(command.input.Item?.status, ['empty', 'utf8', 'large'].includes(mode) ? 'rejected' : 'completed');
    if (mode === 'conflict') throw Object.assign(new Error(), { name: 'ConditionalCheckFailedException' });
    if (mode === 'outage') throw new Error('outage');
    return {};
   });
   assert.deepEqual(await handler(event), { batchItemFailures: mode === 'outage' ? [{ itemIdentifier: 'a' }] : [] });
   mock.restoreAll();
  }
 } finally { mock.restoreAll(); }
});
