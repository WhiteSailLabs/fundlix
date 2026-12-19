# LAB-04 · Replaying one confirmed scheduled task

Decision for [#188](https://github.com/hpoenixf/fundlix/issues/188) · Keep the direct database wake. Kafka can transport a wake, but in this single-Worker experiment it adds a broker, group coordination and a recovery procedure without increasing throughput. A production proposal would need its own evidence for sustained backlog, partitioning, access control, retention, replication and migration.

## Run locally

Use a disposable checkout with the normal locked dependencies installed, Node 26.15.1, Python 3.12 and local Docker Engine 28+. The regular Node test needs no Kafka or Python package. The optional drill downloads a Python wheel and the pinned Apache Kafka 4.1.1 image, publishes a random loopback port and removes its container and temporary sessions on exit. Allow a little over a minute. No service account, model key or production connection is used.

```sh
git rev-parse HEAD
node --test test/kafka-schedule-lab.test.mjs test/schedule.test.mjs
lab="$(mktemp -d)"
python3.12 -m venv "$lab/venv"
"$lab/venv/bin/python" -m pip install --only-binary=:all: --no-deps confluent-kafka==2.12.2
"$lab/venv/bin/python" engineering/kafka-schedule/drill.py
```

Delete the disposable virtual environment when finished. No product configuration changes are needed to stop using this transport. If interrupted externally, identify the specific temporary container before removing it. The experiment never cleans unrelated containers or volumes.

## What crossed the boundary

- Each pair starts with the same UTC instant, schedule ID and revision in two isolated copies of the original SQLite Session profile. The fixture clock is one second before the chosen instant at confirmation. Both confirmations and deterministic Run IDs must match before any wake. The direct case and the subscriber both invoke the same Node adapter, original materializer and Worker with the synthetic gateway.
- The wire value is the canonical UTF-8 JSON encoding of `{schema: "fundlix-schedule-wake@1", runId, reference}` with sorted keys and no spaces. The original `schedule-occurrence@1` reference contains the schedule ID and confirmation hash. The key is the UTF-8 Run ID. Only exact bytes from the local confirmed set can select a session. No paths, documents, grants, prompts or model choices come from Kafka.
- One partition orders offsets within the topic. There is no global order across partitions or topics. One group member owns a partition at a time. Use manual commits after reading the original publication or acknowledging the rejection in the separate dead-letter topic. Producer idempotence, all-replica acknowledgment, an 8 KiB limit, 32 queued messages and a 10 s delivery deadline bound this fixture. One broker provides no replica redundancy.
- Restarted readers reuse the Run and compare the original publication payload hash, usage and the shared `run-progress@1` projection. The cursor reports progress only. The SQLite checks require exactly one Run, publication revision and publication event. Unfinished Runs stop for explicit owner recovery. The transport never decides to retry a provider call.

## Faults and observations

The child exits with code 73 immediately after publication and before its offset commit. A different member must receive that same offset and then the next duplicate. Both must make zero new fixture calls. A malformed record sends only its partition, offset and reason to the dead-letter topic. The drill reads that receipt back and verifies the committed position. Stopping the broker forces a 1.5 s delivery failure. After a 250 ms backoff and restart it retries the same immutable wake once, resumes the committed offset and checks for zero new calls. A dead-letter publication and source offset commit are separate operations. A crash between them can repeat the rejection. Delivery is at least once.

One macOS arm64 observation on the runtime at `f89d8e7f1cd308d754268fcfa3247042424c315a` with the adapter and driver in this change, Docker 29.3.1, cached container image, 1 GiB container limit, 256–512 MiB JVM heap. The first pair was reserved for faults. Five further serial pairs timed from dispatch through Node exit for direct wakes and from produce through offset commit for Kafka. Both include process startup and local report creation. Neither includes confirmation.

| Path | Mean | Maximum | Serial completions/s |
| --- | ---: | ---: | ---: |
| Direct | 256.39 ms | 262.25 ms | 3.90 |
| Kafka | 264.20 ms | 277.29 ms | 3.78 |

Broker and topics ready in 5.382 s. The stop, failed send, restart and replay took 21.893 s together. Lag at reassignment was three offsets and drained to zero. One malformed envelope was read back in the dead-letter topic. All six paired Runs and publications matched. These small serial samples do not establish capacity or a production latency bound. This drill does not exercise PostgreSQL, concurrent paid attempts, a multi-broker outage or real delivery channels.
