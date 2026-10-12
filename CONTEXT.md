# Event Processing

A lab for demonstrating reliable processing of uploaded files.

## Language

**Job**:
Processing one uploaded object version, uniquely identified by its bucket, key, and version.

**Duplicate delivery**:
Another delivery for the same job; it must not create another stored result.

**Rejected job**:
A job whose input is invalid and will not be retried.

**Exhausted job**:
A job whose message moves to the dead-letter queue after five failed deliveries.

**Replay**:
A manual return of a dead-letter message for another processing attempt.

**Portfolio demonstration**:
A reproducible exercise with documented steps and evidence of its outcome.
