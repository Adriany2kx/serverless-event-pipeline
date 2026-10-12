# Architecture decisions

## 1. Immutable version identity and conditional terminal persistence

Accepted. Enable S3 versioning; derive identity from bucket/key/version and read that exact version. Calculate a pure summary, then use PutItem with attribute_not_exists(id). There is no lease or processing marker, so crashes and outages cannot permanently suppress retry. Concurrent execution may duplicate S3 reads and CPU, but only one terminal result is stored. This works because computation has no external side effects; adding payment/email/mutation would require an outbox or a recoverable lease/transaction design. No TTL is set because removing the identity item would allow an old replay to create a new outcome. Version and table storage accumulate until deliberate cleanup.

## 2. Standard SQS and per-message failure acknowledgment

Accepted. S3 publishes directly to standard SQS; ordering is unnecessary because versions are independent jobs. Lambda on-demand event functions with partial responses fit bursty event consumption. FIFO, Step Functions, provisioned capacity and an HTTP API do not add value for this bounded pure operation. Terminal invalid file input is recorded and acknowledged; notification corruption and service errors retry and eventually exhaust into DLQ after five receives. Exhaustion is queue state rather than an unreliable worker-written terminal status.

## 3. Bounded processing and retained state

Accepted. Retrieve a 64 KiB plus one-byte range, limit schema to 1000 bounded numeric values, batch one, cap concurrency, and use deadlines. Store only the summary/rejection reason. Oversized uploads consume S3 storage but cannot force unbounded downloads; upload enforcement remains an authenticated operator responsibility. Retain bucket/table on stack deletion to avoid accidental data destruction; document explicit full cleanup and its continuing costs. Alarms are provided without external notification destinations, which remain account/operator configuration.

## 4. Event-source concurrency instead of reserved concurrency

Accepted during deployment preflight. The selected account has a regional Lambda concurrency quota of 10. AWS requires leaving 100 concurrency units unreserved when allocating reservations, so a reservation cannot be configured here. Keep the SQS mapping maximum concurrency at two and use the account unreserved pool. Other Lambda workloads can compete for that pool; throttling remains retryable and queue age/attempt errors reveal pressure. No account quota increase is requested.

## 5. Public demonstration with a fixed shared upload budget

Accepted. A minimal HTML/TypeScript page, served by a separate Lambda through HTTP API, uploads through server-side AWS credentials. No browser secrets or login are needed for the explicitly limited public demo. An atomic conditional counter in the retained results table permits five uploads across all visitors; it has no expiry/reset. Failed/uncertain uploads remain charged to the counter and SDK mutation retries are disabled, preserving the upload ceiling. A burst-5/rate-2 HTTP API throttle reduces request volume but is best effort and is not a total cost cap. Result IDs are unguessable capabilities and only demo-prefix records are returned; there is no public job listing. Close the API after the demonstration to stop public read traffic. A production multi-user uploader would need authentication, ownership enforcement, and per-user quotas.
