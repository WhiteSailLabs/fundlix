import { createInterface } from 'node:readline';

class DriverStartFailure extends Error {
  constructor(detail, retryable = false) {
    super('ChromeDriver before port announcement: ' + detail);
    this.retryable = retryable;
  }
}

// Even local driver stderr can contain paths or invocation arguments. Never
// expose raw text. Retain a bounded tail only until readiness, for fixed labels.
function classify(stderr) {
  if (/permission denied|operation not permitted|access is denied/i.test(stderr)) return 'denied';
  if (
    /unknown (?:flag|option)|unrecognized option|invalid argument|error while loading shared libraries/i.test(
      stderr
    )
  )
    return 'invalid configuration';
  if (/address already in use|EADDRINUSE/i.test(stderr)) return 'address in use';
  if (/temporarily unavailable|EAGAIN/i.test(stderr)) return 'temporarily unavailable';
  return stderr ? 'unclassified' : 'none';
}

export function waitForDriverPort(child, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let tail = '';
    const lines = createInterface({ input: child.stdout });
    const drain = (chunk) => {
      tail = (tail + chunk.subarray(-4096).toString('utf8')).slice(-4096);
    };
    const finish = (error, port) => {
      clearTimeout(timer);
      lines.close();
      child.off('error', onError);
      child.off('close', onClose);
      child.stderr.off('data', drain);
      child.stderr.resume();
      if (error) reject(error);
      else resolve(port);
    };
    const onError = (cause) => {
      const code = ['ENOENT', 'EACCES', 'EAGAIN', 'ENOEXEC', 'EPERM'].includes(cause.code)
        ? cause.code
        : 'other';
      finish(new DriverStartFailure('spawn=' + code, code === 'EAGAIN'));
    };
    const onClose = (code, signal) => {
      const hint = classify(tail);
      const temporary =
        !signal && code === 1 && !['denied', 'invalid configuration'].includes(hint);
      finish(
        new DriverStartFailure(
          'exit=' + code + ', signal=' + (signal ?? 'none') + ', stderr=' + hint,
          temporary
        )
      );
    };
    const timer = setTimeout(() => {
      // close follows stdio drain. If a descendant inherited a pipe, a known
      // driver exit still wins; a live driver with no port is not retried.
      if (child.exitCode != null || child.signalCode != null)
        onClose(child.exitCode, child.signalCode);
      else finish(new DriverStartFailure('timeout waiting for port, stderr=' + classify(tail)));
    }, timeoutMs);
    child.stderr.on('data', drain);
    child.once('error', onError);
    child.once('close', onClose);
    lines.on('line', (line) => {
      const match = /started successfully on port (\d+)\b/i.exec(line);
      if (!match || child.exitCode != null || child.signalCode != null) return;
      const port = Number(match[1]);
      if (port > 0 && port <= 65535) finish(null, port);
      else finish(new DriverStartFailure('invalid port announcement'));
    });
  });
}

export async function withDriverStartupRetry(start, diagnostic = () => {}) {
  for (const attempt of [1, 2]) {
    try {
      return await start();
    } catch (error) {
      // start settles only after teardown. Session creation, commands and PDF
      // assertions do not throw this private pre-handshake error type.
      if (!(error instanceof DriverStartFailure)) throw error;
      diagnostic('attempt ' + attempt + '/2: ' + error.message);
      if (!error.retryable || attempt === 2) throw error;
    }
  }
}
