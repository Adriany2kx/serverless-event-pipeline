import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';

export const MAX_BYTES = 64 * 1024;
const object = z.object({ bucket: z.object({ name: z.string().min(1).max(63) }), object: z.object({ key: z.string().min(1).max(4096), versionId: z.string().min(1).max(1024).refine(v => v !== 'null') }) });
const envelope = z.object({ Records: z.array(z.object({ eventSource: z.literal('aws:s3'), eventName: z.string().startsWith('ObjectCreated:'), s3: object })).min(1).max(10) });
const input = z.object({ values: z.array(z.number().finite().min(-1_000_000).max(1_000_000)).min(1).max(1000) }).strict();
export type Job = { bucket: string; key: string; version: string };
export type Result = Job & { id: string; status: 'completed' | 'rejected'; count?: number; sum?: number; reason?: string };
export type Ports = { bucket: string; read(job: Job): Promise<string>; save(result: Result): Promise<boolean>; log(event: string, detail: Record<string, unknown>): void };
export class InvalidInput extends Error {}
export function jobId(job: Job): string { return createHash('sha256').update(JSON.stringify([job.bucket, job.key, job.version])).digest('hex'); }
export function createHandler(ports: Ports) {
  return async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const batchItemFailures: { itemIdentifier: string }[] = [];
    for (const message of event.Records) {
      try {
        const raw: unknown = JSON.parse(message.body);
        if (z.object({ Service: z.literal('Amazon S3'), Event: z.literal('s3:TestEvent'), Bucket: z.literal(ports.bucket) }).safeParse(raw).success) continue;
        const notification = envelope.parse(raw);
        for (const record of notification.Records) {
          const job: Job = { bucket: record.s3.bucket.name, key: decodeURIComponent(record.s3.object.key.replace(/\+/g, ' ')), version: record.s3.object.versionId };
          if (job.bucket !== ports.bucket || !job.key.startsWith('uploads/') || Buffer.byteLength(job.key) > 1024) throw new Error('Unexpected object identity');
          let result: Result;
          try {
            const text = await ports.read(job);
            if (Buffer.byteLength(text) > MAX_BYTES) throw new InvalidInput('File exceeds 64 KiB');
            let data: unknown;
            try { data = JSON.parse(text); } catch { throw new InvalidInput('Invalid JSON'); }
            const parsed = input.safeParse(data);
            if (!parsed.success) throw new InvalidInput('Expected only values: 1–1000 finite numbers between -1000000 and 1000000');
            result = { ...job, id: jobId(job), status: 'completed', count: parsed.data.values.length, sum: parsed.data.values.reduce((a, b) => a + b, 0) };
          } catch (error) {
            if (!(error instanceof InvalidInput)) throw error;
            result = { ...job, id: jobId(job), status: 'rejected', reason: error.message };
          }
          const inserted = await ports.save(result);
          ports.log(inserted ? result.status : 'duplicate', { id: result.id });
        }
      } catch (error) {
        ports.log('attemptFailed', { messageId: message.messageId, error: error instanceof Error ? error.name : 'UnknownError' });
        batchItemFailures.push({ itemIdentifier: message.messageId });
      }
    }
    return { batchItemFailures };
  };
}
