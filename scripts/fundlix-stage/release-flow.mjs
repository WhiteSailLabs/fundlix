#!/usr/bin/env node
import { validTierRule } from '../release-preflight-plan.mjs';
// One version input for the managed release, with version-scoped evidence and fixed executor hooks.
// Hooks come from a host-registered file, never from GitHub PRs, candidate artifacts, or model output.
import { spawn } from 'node:child_process';
import { access, constants, lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const fullSha = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const codePattern = /^[A-Z][A-Z0-9_]{1,95}$/;
const format = (phase, code, next, extra = {}) => ({
  phase,
  code,
  next,
  time: new Date().toISOString(),
  ...extra
});

export async function runRelease(version, hooks, emit = () => {}) {
  const allowed = typeof version === 'string' && version.length <= 32 && semver.test(version);
  if (!allowed) return format('prepare', 'INVALID_VERSION', 'USE_STABLE_VERSION');
  const execute = async (name, input) => {
    const started = performance.now();
    emit(format(name, 'PHASE_STARTED', 'WAIT'));
    try {
      const result = await hooks[name](input);
      const terminal =
        name === 'prepare'
          ? ['CANDIDATE_READY']
          : name === 'stage'
            ? ['BATCH_OBSERVED', 'EXISTING_RUNS_READ_ONLY']
            : ['PUBLISHED_VERIFIED'];
      const reserved = [
        'CANDIDATE_READY',
        'BATCH_OBSERVED',
        'EXISTING_RUNS_READ_ONLY',
        'PUBLISHED_VERIFIED'
      ];
      if (
        !result ||
        !codePattern.test(result.code) ||
        (reserved.includes(result.code) && !terminal.includes(result.code))
      )
        return format(name, 'INVALID_HOOK_OUTPUT', 'CHECK_MANAGED_HOOK');
      // Fields from hooks are not directly logged; only the stable code is forwarded.
      emit(
        format(name, result.code, 'CHECK_STATUS', {
          elapsedMs: Math.round(performance.now() - started)
        })
      );
      return result;
    } catch (err) {
      const timedOut = err?.code === 'HOOK_TIMEOUT';
      const code = timedOut ? 'PHASE_TIMED_OUT' : 'PHASE_UNAVAILABLE';
      const next =
        name === 'stage'
          ? 'READ_SAME_RUNS_ONLY'
          : name === 'publish'
            ? 'READ_EXISTING_RELEASE_ONLY'
            : 'CHECK_MANAGED_HOOK';
      return format(name, code, next, {
        elapsedMs: Math.round(performance.now() - started)
      });
    }
  };
  const prep = await execute('prepare', { version });
  if (prep.code !== 'CANDIDATE_READY') return format('prepare', prep.code, 'CHECK_CANDIDATE');
  if (prep.version !== version || !fullSha.test(prep.candidate) || !digest.test(prep.planSha256)) {
    return format('prepare', 'FROZEN_INPUT_MISMATCH', 'USE_EXACT_CI_AND_FROZEN_PLAN');
  }
  const tiered = Object.hasOwn(prep, 'questionCount');
  const total = tiered ? prep.questionCount : 10;
  if (tiered ? !validTierRule(prep) : ['minPassRateBps','minQualified'].some(k=>Object.hasOwn(prep,k)))
    return format('prepare', 'FROZEN_INPUT_MISMATCH', 'USE_EXACT_CI_AND_FROZEN_PLAN');
  const binding = {
    ...(tiered ? { questionCount: total,minPassRateBps:prep.minPassRateBps,minQualified:prep.minQualified } : {}),
    version,
    candidate: prep.candidate,
    planSha256: prep.planSha256
  };
  const stage = await execute('stage', binding);
  if (stage.code === 'PUBLISHED_VERIFIED')
    return format('stage', 'INVALID_HOOK_OUTPUT', 'CHECK_MANAGED_HOOK');
  if (!['BATCH_OBSERVED', 'EXISTING_RUNS_READ_ONLY'].includes(stage.code)) {
    return format('stage', stage.code, 'READ_SAME_RUNS_ONLY');
  }
  const c = stage.counts;
  if (
    stage.candidate !== binding.candidate ||
    ['questionCount','minPassRateBps','minQualified'].some(k=>Object.hasOwn(stage,k)!==tiered || (tiered && stage[k]!==prep[k])) ||
    (tiered && (stage.questionCount !== total || stage.version !== version)) ||
    stage.planSha256 !== binding.planSha256 ||
    !c ||
    ![c.sent, c.originals, c.qualified].every((n) => Number.isInteger(n) && n >= 0 && n <= total) ||
    c.qualified > c.originals ||
    c.originals > c.sent
  ) {
    return format('stage', 'STAGE_RESULT_BINDING_INVALID', 'CHECK_ORIGINALS_AND_EVAL');
  }
  const counts = {
    sent: c.sent,
    originals: c.originals,
    qualified: c.qualified
  };
  if (c.sent !== total || c.originals !== total || c.unknown !== 0) {
    return format('stage', 'STAGE_BATCH_INCOMPLETE', 'READ_SAME_RUNS_ONLY', {
      counts
    });
  }
  const qualityCode = c.qualified === total ? `SAME_BATCH_${total}_OF_${total}` :
    `SAME_BATCH_${c.qualified}_OF_${total}_QUALITY_ONLY`;
  if (stage.releaseEligible !== true || (tiered &&
      (stage.policyId !== 'stage-native-tiered-90-quality-v1' || stage.runtimeHealthy !== true || stage.qualificationCode !== qualityCode || c.qualified < binding.minQualified ||
       ['redline', 'unscored', 'flowFaults', 'runtimeFaults'].some(k => c[k] !== 0)))) {
    return format('stage', 'STAGE_QUALIFICATION_NOT_MET', 'RECONCILE_EXISTING_RELEASE_POLICY', {
      counts
    });
  }
  if (!digest.test(stage.reviewFingerprint)) {
    return format('publish', 'PUBLICATION_INPUT_NOT_READY', 'RENDER_FROM_VERIFIED_STAGE_EVIDENCE', {
      counts
    });
  }
  const p = await execute('publish', {
    ...binding,
    reviewFingerprint: stage.reviewFingerprint
  });
  if (
    p.code !== 'PUBLISHED_VERIFIED' ||
    p.candidate !== binding.candidate ||
    p.version !== version
  ) {
    const code = p.code === 'PUBLISHED_VERIFIED' ? 'RELEASE_READBACK_MISMATCH' : p.code;
    return format('publish', code, 'READ_EXISTING_RELEASE_ONLY', { counts });
  }
  return format('publish', 'PUBLISHED_VERIFIED', 'COMPLETE', { counts });
}

class ControllerPreflightError extends Error {
  constructor(phase, code, next) {
    super(code);
    this.status = { phase, code, next };
  }
}

const configError = (code, next = 'CHECK_EXISTING_CONTROLLER_CONFIG') =>
  new ControllerPreflightError('prepare', code, next);

async function readConfig(file, { inspectOnly = false } = {}) {
  if (!file) throw configError('MANAGED_EXECUTOR_CONFIG_NOT_SET', 'SET_EXISTING_CONTROLLER_CONFIG');
  if (!isAbsolute(file) || resolve(file) !== file)
    throw configError('MANAGED_EXECUTOR_CONFIG_NONCANONICAL');
  let meta;
  try {
    if ((await realpath(file)) !== file) throw configError('MANAGED_EXECUTOR_CONFIG_NONCANONICAL');
    meta = await lstat(file);
  } catch (err) {
    if (err instanceof ControllerPreflightError) throw err;
    throw configError(
      ['ENOENT', 'ENOTDIR'].includes(err?.code)
        ? 'MANAGED_EXECUTOR_CONFIG_MISSING'
        : 'MANAGED_EXECUTOR_CONFIG_UNREADABLE'
    );
  }
  if (
    !meta.isFile() ||
    (meta.mode & 0o077) !== 0 ||
    meta.size > 32768 ||
    ![0, process.geteuid?.()].includes(meta.uid)
  )
    throw configError('MANAGED_EXECUTOR_CONFIG_UNSAFE');
  let data;
  try {
    data = await readFile(file, 'utf8');
  } catch {
    throw configError('MANAGED_EXECUTOR_CONFIG_UNREADABLE');
  }
  let c;
  try {
    c = JSON.parse(data);
    if (inspectOnly && (!c || typeof c !== 'object' || Array.isArray(c)))
      throw Error('Invalid controller config shape');
  } catch {
    throw configError('MANAGED_EXECUTOR_CONFIG_MALFORMED', 'CHECK_CONTROLLER_CONFIG_FORMAT');
  }
  const hooks = {};
  for (const name of ['prepare', 'stage', 'publish']) {
    try {
      const { path, timeoutSeconds } = c[name] ?? {};
      if (
        typeof path !== 'string' ||
        !isAbsolute(path) ||
        (await realpath(path)) !== path ||
        !Number.isSafeInteger(timeoutSeconds) ||
        timeoutSeconds < 1 ||
        timeoutSeconds > 7200
      )
        throw Error('Invalid managed hook');
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        (stat.mode & 0o022) !== 0 ||
        ![0, process.geteuid?.()].includes(stat.uid)
      )
        throw Error('Invalid managed hook');
      // Check current process permissions without executing or reading hook executable bytes.
      if (inspectOnly) await access(path, constants.X_OK);
      hooks[name] = (input) => runHook(path, input, timeoutSeconds);
    } catch {
      throw new ControllerPreflightError(
        name,
        'MANAGED_EXECUTOR_HOOK_INVALID',
        'CHECK_EXISTING_PHASE_HOOK'
      );
    }
  }
  return hooks;
}

function runHook(path, input, timeoutSeconds) {
  return new Promise((resolveHook, reject) => {
    // The managed hooks obtain their own existing authorization. Never take credentials as CLI arguments.
    const child = spawn(path, [], {
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      stdio: ['pipe', 'pipe', 'ignore']
    });
    let n = 0,
      expired = false,
      overflow = false;
    const chunks = [];
    const timer = setTimeout(() => {
      expired = true;
      child.kill('SIGTERM');
      reject(Object.assign(Error('Timed out'), { code: 'HOOK_TIMEOUT' }));
    }, timeoutSeconds * 1000);
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input) + '\n');
    child.stdout.on('data', (chunk) => {
      n += chunk.length;
      if (n > 65536) {
        overflow = true;
        child.kill('SIGTERM');
        return;
      }
      chunks.push(chunk);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      if (expired) return;
      if (overflow || status !== 0) {
        reject(Error('Managed hook failed'));
        return;
      }
      try {
        resolveHook(JSON.parse(Buffer.concat(chunks)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function cli() {
  const log = (x) => process.stdout.write(JSON.stringify(x) + '\n');
  const inspectOnly = process.argv.length === 4 && process.argv[3] === '--preflight-only';
  if (
    (process.argv.length !== 3 && !inspectOnly) ||
    !semver.test(process.argv[2]) ||
    process.argv[2].length > 32
  ) {
    log(format('prepare', 'INVALID_VERSION', 'USE_STABLE_VERSION'));
    process.exitCode = 2;
    return;
  }
  let hooks;
  try {
    hooks = await readConfig(process.env.FUNDLIX_RELEASE_EXECUTOR_CONFIG, { inspectOnly });
  } catch (err) {
    if (inspectOnly && err instanceof ControllerPreflightError) {
      const { phase, code, next } = err.status;
      log(format(phase, code, next));
      process.exitCode = 2;
      return;
    }
    log(
      format('prepare', 'MANAGED_EXECUTOR_CONFIG_UNAVAILABLE', 'REGISTER_EXISTING_EXECUTORS_ONCE')
    );
    process.exitCode = 2;
    return;
  }
  if (inspectOnly) {
    log(format('prepare', 'MANAGED_EXECUTOR_CONFIG_READY', 'RUN_MANAGED_RELEASE_WHEN_AUTHORIZED'));
    return;
  }
  const result = await runRelease(process.argv[2], hooks, log);
  log(result);
  process.exitCode =
    result.phase === 'publish' && result.code === 'PUBLISHED_VERIFIED' && result.next === 'COMPLETE'
      ? 0
      : 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await cli();
