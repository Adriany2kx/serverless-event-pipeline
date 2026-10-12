# Serverless event pipeline

A portfolio lab: upload a small JSON file, process its immutable S3 version, and store one completed or rejected result. Deployable AWS CDK infrastructure with local tests and a live smoke-test script.

```mermaid
flowchart LR
  U[Authenticated uploader] -->|uploads/ JSON| S[S3 versioned private bucket]
  S -->|ObjectCreated notification| Q[SQS standard queue]
  Q -->|batch 1; partial responses| L[Lambda Node 22 ARM]
  L -->|GetObjectVersion; bounded range| S
  L -->|conditional PutItem| D[DynamoDB result per version]
  Q -->|5 failed receives| X[DLQ; 14 day retention]
  X -->|manual operator replay| Q
  L --> C[CloudWatch logs and alarms]
  Q --> C
  X --> C
```

## Limited online demo

The live demo is [available here](https://o1wpgyriq7.execute-api.eu-west-2.amazonaws.com/). The stack outputs `DemoUrl`: a simple public page for entering or choosing JSON and viewing the asynchronous result. Five uploads are shared across all visitors, enforced with an atomic conditional DynamoDB update. The counter does not expire or automatically reset. Failed or uncertain uploads still consume a try. JSON schema rejection also consumes a try; payloads above 64 KiB are blocked before the counter changes.

An HTTP API serves the page and calls a separate demo Lambda. Its stage throttles requests to 2/second with a burst of 5 (AWS throttling is best effort). The demo role can upload only under `uploads/demo/`, read table items, and update only the `demo-quota` key. Public results are restricted to demo jobs and require possession of their unguessable 256-bit job ID. There is no login or list endpoint. Do not upload confidential information. The five-try cap limits uploads, not page/API reads or total AWS charges; disable/delete the demo API when the exercise ends. The original authenticated CLI pipeline does not consume demo tries.

Frontend verification on 2026-10-12: 14/14 local tests, strict TypeScript, build and CDK synthesis passed. In the deployed browser, submitting the example produced Completed, count 3, sum 25; remaining tries changed from five to four. The live quota was deliberately not exhausted. The hard cap and concurrent admission were checked in local tests.

## Contract

Upload UTF-8 JSON under `uploads/`, at most 65,536 bytes:

```json
{"values":[10,20,-5]}
```

Only `values` is accepted: 1–1000 finite numbers in [-1000000,1000000]. The result contains count 3 and sum 25. JavaScript floating point arithmetic is used; this is not a financial calculation. Invalid JSON, UTF-8, schema or size produces a terminal `rejected` result with a bounded reason; payload contents are never logged or stored.

Identity is SHA-256 of a JSON tuple `[bucket,key,versionId]`, avoiding delimiter ambiguity. S3 keys are URL decoded. Overwrites have different versions and therefore different jobs. Null versions, malformed notifications, unexpected bucket/prefix and infrastructure errors retry rather than silently disappear. S3's setup test event is acknowledged explicitly. One SQS message can contain up to 10 S3 records; the configured delivery batch is one SQS message.

## Local verification

Requires Node 20.19+ and npm. All project commands use local dependencies. The Lambda target is Node 22; the host Node 20 can compile and run the local tests.

```powershell
npm ci
npm run build
npm run check
```

`check` runs strict TypeScript, behavior and CDK assertion tests, bundles the SDK into the Lambda asset, and synthesizes CloudFormation with lookups disabled. No credentials are needed. Run build before standalone `npm test`, since the stack tests read the Lambda asset. On 2026-10-12, `npm run check` passed: strict typecheck, bundled asset, 10/10 tests (including SDK boundary and CDK assertions), and credential-free CDK synth. npm dependency audit reported zero vulnerabilities. The Node 20 host emitted an SDK warning about future Node 22 requirements; deployed runtime is already Node 22. CDK also reported unconfigured optional feature flags.

## Deployment

Choose a sandbox AWS account and London (`eu-west-2`). Authenticate yourself and verify the account before executing these commands. Deployment creates billable resources and requires CDK bootstrap permissions. Do not grant the uploader broad bucket access; scope PutObject to the deployed bucket's `uploads/*` prefix.

```powershell
$env:AWS_REGION = 'eu-west-2'
$env:AWS_DEFAULT_REGION = 'eu-west-2'
aws sts get-caller-identity
npm ci
npm run build
npx cdk bootstrap aws://ACCOUNT_ID/eu-west-2
npx cdk diff
npx cdk deploy --outputs-file cdk.out/outputs.json
```

Replace ACCOUNT_ID deliberately. Read BucketName, TableName and queue outputs from the deployment. Upload `fixtures/valid.json` with `aws s3api put-object --bucket BUCKET --key uploads/demo.json --body fixtures/valid.json`; retain the returned VersionId. Inspect the result with DynamoDB using the SHA-256 identity algorithm, or scan the small lab table from the console. Upload `fixtures/rejected.json` to demonstrate rejection. Upload again to the same key to demonstrate a distinct version/result. To demonstrate duplicate delivery, send the same S3 notification JSON (same bucket, key and version) twice to QueueUrl with an operator role, then verify that one item exists. After deployment, run the smoke test below to exercise real service integration.

## Live smoke test

Run from the repository root after deployment. Requires PowerShell 7 and authenticated AWS CLI access to the same account. The script checks the account identity before creating test uploads.

```powershell
./scripts/smoke.ps1 -ExpectedAccount YOUR_ACCOUNT_ID -Region eu-west-2
```

It checks valid sum/count, confirms three duplicate deliveries in worker logs, verifies exactly two stored results for two versions of one key, and checks schema rejection and empty-file rejection. Test objects and result records remain for inspection. It uses a table scan suitable for this small lab. No production load or service outage is induced.

### Recorded deployment verification

On 2026-10-12, the EventPipeline stack reached CREATE_COMPLETE in eu-west-2. The live smoke test passed valid sum/count, three observed duplicate deliveries, overwrite creating a distinct version/result, invalid schema rejection, and zero-byte rejection. Run ID: `37ae87e7db8b4b3781a29a518161b89b`. The DLQ had zero visible and zero in-flight messages. Local checks passed 10/10 tests, strict TypeScript, bundle build, and CDK synth. Live transient outage injection, DLQ exhaustion/redrive, and production load were not tested; transient/mixed-batch recovery is covered by local behavior tests. Rejected-job alarms may enter ALARM as expected after this exercise.

## Retries and replay

Transient S3/DynamoDB/network failures return only the failing SQS message ID. No in-progress state is persisted. If the process dies after committing but before acknowledgment, its retry cannot overwrite the existing item. If one S3 record fails after other records in its message succeeded, those earlier results remain deduplicated on retry. DLQ movement is queue-managed, not a DynamoDB `exhausted` status. There is no guarantee of one execution: there is one stored outcome per immutable job.

The worker has a 30 second timeout, 256 MiB memory, no reserved concurrency and event-source maximum concurrency 2. Queue visibility is 180 seconds (six times the timeout), with no batching window. SDK operations have 5 second abort deadlines and at most two attempts; S3 retrieves at most 65,537 bytes via Range. Original objects may be larger on disk; processing/download allocation is bounded. Queue messages expire after four days; DLQ retention is 14 days. Do not delete source versions while retries or replay remain possible.

When the DLQ alarm fires, inspect message body and worker logs. Correct service/IAM failures before replay. Malformed notifications require correcting the envelope while preserving the intended version identity. Rejected inputs cannot be changed in place: upload a corrected file as a new version. Use an operator role (the Lambda role has no redrive rights):

```powershell
aws sqs start-message-move-task --source-arn DLQ_ARN --destination-arn QUEUE_ARN --max-number-of-messages-per-second 1
aws sqs list-message-move-tasks --source-arn DLQ_ARN
```

This moves all eligible DLQ messages; inspect first. Redrive requires SQS receive/delete/get attributes/start move permissions on the DLQ and send permissions on the destination. Monitor the task and cancel if failures recur. Message redrive resets retention/enqueue metadata; keep operator evidence externally. A permanently unavailable source version or bad envelope can return to the DLQ.

## Monitoring and security

Five alarms: recorded rejected jobs, caught attempt failures, uncaught Lambda errors/timeouts, visible DLQ messages, and source queue age >=300 seconds. Two log metric filters count newly stored rejections and failed deliveries. Logs retain seven days and omit file content and object identity except its hash. Alarms have no email/SNS actions; inspect them in CloudWatch or attach an approved notification destination. Default alarm metric periods are five minutes, so alerts are not immediate.

S3 blocks public access and enforces TLS; both queues enforce TLS and use SQS-managed encryption. DynamoDB and S3 use managed encryption. Worker permissions are only GetObjectVersion on `uploads/*`, PutItem on this table, SQS consumer permissions on this queue, and log writes. CDK's separate S3 notification provider also has infrastructure configuration permissions; it is not the worker. S3 queue send permission is scoped to the exact bucket ARN. There are no application credentials, VPC or NAT gateway. The optional limited public demo has its own upload role and HTTP endpoint, described above.

## Cleanup

Bucket and table are retained to prevent accidental data loss. `npx cdk destroy` removes the worker, queues, alarms and log group but keeps those stateful resources, which can still accrue storage charges. Export results and record bucket/table names first. Deleting queues discards pending and DLQ jobs. Stop uploads and drain or deliberately discard pending work before destroying.

For full cleanup, manually delete the retained table and every bucket version and delete marker, then the bucket. `aws s3 rm --recursive` does not remove noncurrent versions. Use S3 console **Empty bucket**, verify the exact bucket/account, then **Delete bucket**, and DynamoDB console **Delete table**. CDK bootstrap assets and its stack are shared account infrastructure; review their retention separately. This repository deliberately includes no automatic destructive cleanup script.

## Cost assumptions (checked 2026-10-12)

Planning region: eu-west-2 (London), on-demand ARM Lambda, standard SQS, DynamoDB Standard on-demand, S3 Standard, no free tier or credits assumed, USD before tax. A 10,000 upload/month exercise with 1 KiB files, 1 KiB result items, 200 ms Lambda average duration, no duplicates/retries and 1 MiB logs implies 500 GB-seconds, 10,000 Lambda requests, 10,000 S3 PUTs plus GETs, roughly 30,000 SQS send/receive/delete request units plus idle polling, 10,000 DynamoDB writes, about 10 MiB S3 version storage and 10 MiB table storage. Repeated overwrites accumulate versions and results; no TTL/lifecycle deletes identity records.

Budget formula: `500 * London ARM GB-second rate + 10000 * Lambda request rate + S3 PUT/GET/storage + SQS requests/polling + DynamoDB writes/storage + logs + 2 custom metrics + 5 alarms + bootstrap storage`. AWS's public Lambda example gives $0.20/million requests and $0.0000133334/ARM GB-second, yielding about $0.0087 Lambda alone at those example rates. This is not a verified London all-in quote. CloudWatch's example gives $0.10/standard alarm-month ($0.50 for five), and custom metrics/logs can dominate this tiny workload. Region selectors on pricing pages do not expose all London prices through static documentation; obtain a current London estimate in AWS Pricing Calculator before deployment. Retained storage and idle polling persist after activity stops. No fixed total is claimed without regional rate verification.

Official sources: [Lambda/SQS settings](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html), [partial failures](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html), [S3 event structure](https://docs.aws.amazon.com/AmazonS3/latest/userguide/notification-content-structure.html), [version IDs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/AddingObjectstoVersioningEnabledBuckets.html), [conditional writes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html), [DLQ redrive](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html), [Lambda pricing](https://aws.amazon.com/lambda/pricing/), [SQS pricing](https://aws.amazon.com/sqs/pricing/), [S3 pricing](https://aws.amazon.com/s3/pricing/), [DynamoDB pricing](https://aws.amazon.com/dynamodb/pricing/on-demand/), [CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/), [calculator](https://calculator.aws/).

## Glossary and decisions

[CONTEXT.md](CONTEXT.md) defines job, duplicate delivery, rejected job, exhausted job, replay and portfolio demonstration. A **terminal outcome** is a completed/rejected item that is never overwritten. **Partial batch response** identifies failed SQS messages so successful ones can be acknowledged. **Visibility timeout** temporarily hides a received message; it does not prevent duplicate delivery. **Conditional write** atomically inserts only when the job ID is absent. **DLQ** holds deliveries that exhausted retries.

Consequential decisions are recorded in [ADR.md](ADR.md).
