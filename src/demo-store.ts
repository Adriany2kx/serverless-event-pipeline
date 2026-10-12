import { randomUUID } from 'node:crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { jobId, MAX_BYTES } from './worker';
export const DEMO_LIMIT = 5;
export const QUOTA_ID = 'demo-quota';
export class DemoFull extends Error {}
export function createDemoStore(bucket: string, table: string) {
  const s3 = new S3Client({ maxAttempts: 1 });
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 1 }));
  const options = () => ({ abortSignal: AbortSignal.timeout(4000) });
  return {
    async remaining() {
      const result = await db.send(new GetCommand({ TableName: table, Key: { id: QUOTA_ID }, ConsistentRead: true }), options());
      const used = z.number().int().min(0).safeParse(result.Item?.used ?? 0);
      if (!used.success) throw new Error('Invalid quota state');
      return Math.max(0, DEMO_LIMIT - used.data);
    },
    async upload(body: string) {
      if (Buffer.byteLength(body) > MAX_BYTES) throw new RangeError('Maximum upload size is 64 KiB');
      try {
        await db.send(new UpdateCommand({ TableName: table, Key: { id: QUOTA_ID }, UpdateExpression: 'ADD #used :one', ConditionExpression: 'attribute_not_exists(#used) OR #used < :limit', ExpressionAttributeNames: { '#used': 'used' }, ExpressionAttributeValues: { ':one': 1, ':limit': DEMO_LIMIT } }), options());
      } catch (error) {
        if (error instanceof Error && error.name === 'ConditionalCheckFailedException') throw new DemoFull('This demo has used all five tries.');
        throw error;
      }
      // Failed or uncertain uploads keep their consumed try; refunds could weaken the hard cap.
      const key = `uploads/demo/${randomUUID()}.json`;
      const response = await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/json' }), options());
      if (!response.VersionId || response.VersionId === 'null') throw new Error('Upload returned no version');
      return jobId({ bucket, key, version: response.VersionId });
    },
    async result(id: string) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw new RangeError('Invalid job ID');
      const response = await db.send(new GetCommand({ TableName: table, Key: { id }, ConsistentRead: true }), options());
      if (!response.Item) return { status: 'pending' };
      if (typeof response.Item.key !== 'string' || !response.Item.key.startsWith('uploads/demo/')) return { status: 'pending' };
      return z.object({ status: z.enum(['completed', 'rejected']), count: z.number().optional(), sum: z.number().optional(), reason: z.string().optional() }).parse(response.Item);
    },
  };
}
