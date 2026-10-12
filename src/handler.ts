import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { createHandler, InvalidInput, MAX_BYTES } from './worker';
const s3 = new S3Client({ maxAttempts: 2 });
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 2 }));
const bucket = process.env.BUCKET_NAME;
const table = process.env.TABLE_NAME;
if (!bucket || !table) throw new Error('Missing BUCKET_NAME or TABLE_NAME');
export const handler = createHandler({
  bucket,
  async read(job) {
    let response;
    try {
      response = await s3.send(new GetObjectCommand({ Bucket: job.bucket, Key: job.key, VersionId: job.version, Range: `bytes=0-${MAX_BYTES}` }), { abortSignal: AbortSignal.timeout(5000) });
    } catch (error) {
      // An empty immutable object cannot satisfy a byte range and is invalid JSON.
      if (error instanceof Error && error.name === 'InvalidRange') throw new InvalidInput('Empty file');
      throw error;
    }
    if (!response.Body) throw new Error('Missing S3 response body');
    // Range bounds the response even when notification metadata is incorrect.
    const bytes = await response.Body.transformToByteArray();
    if (bytes.length > MAX_BYTES) throw new InvalidInput('File exceeds 64 KiB');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new InvalidInput('Invalid UTF-8'); }
  },
  async save(result) {
    try {
      await db.send(new PutCommand({ TableName: table, Item: result, ConditionExpression: 'attribute_not_exists(id)' }), { abortSignal: AbortSignal.timeout(5000) });
      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  },
  log(event, detail) { console.log(JSON.stringify({ event, ...detail })); },
});
