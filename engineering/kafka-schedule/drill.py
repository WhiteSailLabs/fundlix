"""Opt-in, loopback-only Kafka drill. No customer sessions or provider configuration."""

import json
import os
import socket
import subprocess
import tempfile
import time
from multiprocessing import get_context
from pathlib import Path

from confluent_kafka import Consumer, Producer, TopicPartition
from confluent_kafka.admin import AdminClient, NewTopic

IMAGE = "apache/kafka@sha256:0bc1bb2478f45b6cea78864df86acdc11e8df2c5172477819a4d12942cbe5d40"
TOPIC, DLQ, GROUP = "fixture-wakes", "fixture-rejections", "fixture-worker"
HERE = Path(__file__).resolve().parent
SAMPLES = 5


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=90).strip()


def node(action, directory, due, reference=None):
    args = ["node", str(HERE / "occurrence.mjs"), action, str(directory), str(due)]
    if reference:
        args.append(json.dumps(reference))
    return json.loads(
        subprocess.check_output(args, env={"PATH": os.environ["PATH"]}, timeout=20, text=True)
    )


def config(server):
    return {
        "bootstrap.servers": server,
        "log_level": 0,
        "socket.timeout.ms": 5000,
        "allow.auto.create.topics": False,
    }


def producer(server, timeout=10000):
    return Producer(
        {
            **config(server),
            "enable.idempotence": True,
            "acks": "all",
            "delivery.timeout.ms": timeout,
            "linger.ms": 0,
            "queue.buffering.max.messages": 32,
            "message.max.bytes": 8192,
        }
    )


def send(writer, key, body, topic=TOPIC):
    receipts = []
    writer.produce(
        topic, key=key, value=body, on_delivery=lambda error, msg: receipts.append(error)
    )
    require(writer.flush(12) == 0 and len(receipts) == 1, "delivery outcome unknown")
    return receipts[0]


def subscribe(server, topic=TOPIC, group=GROUP):
    reader = Consumer(
        {
            **config(server),
            "group.id": group,
            "session.timeout.ms": 6500,
            "heartbeat.interval.ms": 1500,
            "auto.offset.reset": "earliest",
            "enable.auto.commit": False,
            "enable.auto.offset.store": False,
            "max.poll.interval.ms": 45000,
            "queued.max.messages.kbytes": 64,
        }
    )
    reader.subscribe([topic])
    return reader


def receive(reader):
    record = reader.poll(22)
    require(record is not None and not record.error(), "no valid record before deadline")
    return record


def commit(reader, record):
    offsets = reader.commit(message=record, asynchronous=False)
    require(
        len(offsets) == 1 and not offsets[0].error and offsets[0].offset == record.offset() + 1,
        "commit not acknowledged",
    )


def encode(event):
    return event["runId"].encode(), json.dumps(
        event, sort_keys=True, separators=(",", ":")
    ).encode()


def dispatch(record, confirmed):
    # The key selects a local fixture. Bytes cannot supply a path, grant or provider.
    item = confirmed.get(record.key())
    if not item or record.value() != encode(item[2])[1]:
        return None
    folder, due, event = item
    receipt = node("consume", folder, due, event["reference"])
    require(receipt["runId"] == event["runId"], "wrong occurrence")
    return receipt


def crash(server, confirmed, marker):
    reader = subscribe(server)
    record = receive(reader)
    saved = dispatch(record, confirmed)
    require(saved and saved["calls"] == 4, "expected first publication")
    marker.write_text(json.dumps([reader.memberid(), record.offset(), saved]))
    os._exit(73)  # Lose the acknowledgement after the original Worker publishes.


def wait_ready(server):
    admin = AdminClient(config(server))
    for _ in range(25):
        try:
            if admin.list_topics(timeout=1).brokers:
                return admin
        except Exception:
            time.sleep(0.2)
    raise RuntimeError("broker unavailable")


def measure(latencies):
    return {
        "n": len(latencies),
        "meanMs": round(1000 * sum(latencies) / len(latencies), 2),
        "maxMs": round(1000 * max(latencies), 2),
        "serialPerSecond": round(len(latencies) / sum(latencies), 2),
    }


def exercise(server, root, broker, started):
    admin = wait_ready(server)
    topics = [NewTopic(topic, 1, 1) for topic in (TOPIC, DLQ)]
    for future in admin.create_topics(topics).values():
        future.result(timeout=12)
    startup = time.monotonic() - started
    writer = producer(server)
    expected, confirmed = {}, {}
    direct, queued = [], []
    for n in range(SAMPLES + 1):
        due = int(time.time() * 1000) - 1000
        direct_dir, kit = root / f"direct-{n}", root / f"kafka-{n}"
        event = node("confirm", kit, due)
        require(event == node("confirm", direct_dir, due), "different confirmations")
        key, body = encode(event)
        require(key not in confirmed, "duplicate benchmark identity")
        confirmed[key] = kit, due, event
        start = time.monotonic()
        expected[key] = node("consume", direct_dir, due, event["reference"])
        if n:
            direct.append(time.monotonic() - start)
    first = next(iter(confirmed))
    key, body = encode(confirmed[first][2])
    for payload in (body, body, b"invalid"):
        require(send(writer, key, payload) is None, "seed not acknowledged")
    marker = root / "crash.json"
    child = get_context("spawn").Process(target=crash, args=(server, confirmed, marker))
    child.start()
    child.join(55)
    if child.is_alive():
        child.terminate()
        child.join()
        raise RuntimeError("consumer did not exit")
    require(child.exitcode == 73, "wrong crash boundary")
    member, offset, saved = json.loads(marker.read_text())
    require(saved == expected[first], "publication differs from direct baseline")
    reader = subscribe(server)
    try:
        for i in range(2):
            msg = receive(reader)
            require(
                member != reader.memberid() and msg.offset() == offset + i,
                "expected reassignment and replay",
            )
            if i == 0:
                _, high = reader.get_watermark_offsets(TopicPartition(TOPIC, 0), timeout=5)
                backlog = high - msg.offset()
            require(dispatch(msg, confirmed) == {**saved, "calls": 0}, "duplicate effect")
            commit(reader, msg)
        msg = receive(reader)
        require(dispatch(msg, confirmed) is None, "invalid wake reached Worker")
        reject = json.dumps(
            {"partition": msg.partition(), "offset": msg.offset(), "reason": "invalid-envelope"}
        )
        require(send(writer, key, reject, DLQ) is None, "unconfirmed rejection")
        commit(reader, msg)
        for key, (_, _, event) in list(confirmed.items())[1:]:
            start = time.monotonic()
            require(send(writer, *encode(event)) is None, "delivery failed")
            msg = receive(reader)
            require(dispatch(msg, confirmed) == expected[key], "different Run, report or usage")
            commit(reader, msg)
            queued.append(time.monotonic() - start)
        position = reader.committed([TopicPartition(TOPIC, 0)], timeout=5)[0].offset
        _, high = reader.get_watermark_offsets(TopicPartition(TOPIC, 0), timeout=5)
        require(high == position == SAMPLES + 3, "unexpected remaining lag")
    finally:
        reader.close()
    verifier = subscribe(server, DLQ, "fixture-auditor")
    try:
        require(receive(verifier).value() == reject.encode(), "wrong rejection receipt")
    finally:
        verifier.close()
    # The only retry here is an immutable wake. Never retry a provider request.
    interrupted = time.monotonic()
    docker("stop", "--time", "10", broker)
    require(send(producer(server, 1500), first, body) is not None, "outage not observed")
    time.sleep(0.25)
    docker("start", broker)
    wait_ready(server)
    require(send(producer(server), first, body) is None, "retry not acknowledged")
    resumed = subscribe(server)
    try:
        replay = receive(resumed)
        require(replay.offset() == position, "offset lost after restart")
        require(dispatch(replay, confirmed) == {**saved, "calls": 0}, "outage duplicated work")
        commit(resumed, replay)
    finally:
        resumed.close()
    print(
        json.dumps(
            {
                "readyMs": round(startup * 1000),
                "outageRoundTripMs": round((time.monotonic() - interrupted) * 1000),
                "direct": measure(direct),
                "kafka": measure(queued),
                "lag": [backlog, high - position],
                "reassigned": True,
                "duplicateCalls": 0,
                "dlq": 1,
                "outageRecovered": True,
                "sameRunAndPublication": True,
                "model": "fixture",
            }
        )
    )


def main():
    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    require(endpoint.startswith("unix:///") and not os.getenv("DOCKER_HOST"), "use local Docker")
    require(
        int(docker("version", "--format", "{{.Server.Version}}").split(".")[0]) >= 28,
        "need Engine 28+",
    )
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        server = "127.0.0.1:" + str(probe.getsockname()[1])
    started = time.monotonic()
    broker = docker(
        "run",
        "-d",
        "--memory=1g",
        "-p",
        server + ":9092",
        "-e",
        "KAFKA_NODE_ID=1",
        "-e",
        "KAFKA_PROCESS_ROLES=broker,controller",
        "-e",
        "KAFKA_LISTENERS=PLAINTEXT://:9092,CONTROLLER://127.0.0.1:9093",
        "-e",
        "KAFKA_CONTROLLER_LISTENER_NAMES=CONTROLLER",
        "-e",
        "KAFKA_LISTENER_SECURITY_PROTOCOL_MAP=PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT",
        "-e",
        "KAFKA_CONTROLLER_QUORUM_VOTERS=1@127.0.0.1:9093",
        "-e",
        "KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR=1",
        "-e",
        "KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS=100",
        "-e",
        "KAFKA_AUTO_CREATE_TOPICS_ENABLE=false",
        "-e",
        "KAFKA_ADVERTISED_LISTENERS=PLAINTEXT://" + server,
        "-e",
        "KAFKA_HEAP_OPTS=-Xms256m -Xmx512m",
        IMAGE,
    )
    try:
        with tempfile.TemporaryDirectory(prefix="fundlix-kafka-") as temp:
            exercise(server, Path(temp), broker, started)
    finally:
        docker("rm", "-fv", broker)


if __name__ == "__main__":
    main()
