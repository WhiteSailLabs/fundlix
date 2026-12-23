import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openSystemChrome } from './fixtures/system-chrome.mjs';

// A fake driver starts a descendant representing Chrome's still-open process.
// Both ignore SIGTERM and share a process group and stdout. This is deliberately
// not a mock of the cleanup itself; these are actual local child processes.
const fakeDriver = `#!/usr/bin/env node
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
const worker=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:['ignore','inherit','inherit']});
fs.writeFileSync(process.env.FIXTURE_PID_FILE,JSON.stringify([process.pid,worker.pid]));
process.on('SIGTERM',()=>{});
const server=http.createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if (process.env.FIXTURE_SESSION_MODE==='fail') {
    res.writeHead(500);
    return res.end(JSON.stringify({value:{error:'session not created'}}));
  }
  if (req.method==='DELETE' && req.url==='/session/synthetic')
    fs.writeFileSync(process.env.FIXTURE_PID_FILE+'.deleted','deleted');
  res.end(JSON.stringify({value:req.url==='/session'?{sessionId:'synthetic'}:'fixture result'}));
});
server.listen(0,'127.0.0.1',()=>console.log('ChromeDriver was started successfully on port '+server.address().port));
`;

async function alive(pid) {
  try {
    process.kill(pid, 0);
    // Linux's init may not have reaped an already stopped orphan yet.
    const stat = await readFile('/proc/' + pid + '/stat', 'utf8').catch(() => '');
    return !/^.*\) Z /s.test(stat);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return false;
  }
}

async function exerciseCleanup(mode) {
  const dir = await mkdtemp(resolve('test-output-system-chrome-'));
  const pidFile = join(dir, 'pids.json');
  const env = {
    PATH: dir + ':' + process.env.PATH,
    FIXTURE_PID_FILE: pidFile,
    FIXTURE_SESSION_MODE: mode
  };
  const prior = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  await writeFile(join(dir, 'chromedriver'), fakeDriver, { mode: 0o700 });
  Object.assign(process.env, env);
  const cleanup = [];
  let pids = [];
  try {
    const browser = openSystemChrome({ after: (fn) => cleanup.push(fn) });
    if (mode === 'fail') await assert.rejects(browser, /ChromeDriver/);
    else assert.equal(await (await browser).command('/title', {}), 'fixture result');
    pids = JSON.parse(await readFile(pidFile, 'utf8'));
    assert.equal(pids.length, 2);
    // Use the same cleanup hook the browser test runner registers, including
    // the case where it fires after test failure.
    for (const fn of cleanup) await fn();
    if (mode !== 'fail') assert.equal(await readFile(pidFile + '.deleted', 'utf8'), 'deleted');
    for (let n = 0; n < 20 && (await Promise.all(pids.map(alive))).some(Boolean); n++)
      await delay(50);
    assert.deepEqual(await Promise.all(pids.map(alive)), [false, false]);
  } finally {
    // Even old broken versions can be proved red without leaking processes.
    if (!pids.length) pids = await readFile(pidFile, 'utf8').then(JSON.parse, () => []);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    for (const [name, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

test(
  'failed ChromeDriver session releases a stubborn driver and its inherited-pipe descendant',
  { skip: process.platform !== 'linux', timeout: 12_000 },
  () => exerciseCleanup('fail')
);

test(
  'successful ChromeDriver session attempts DELETE then releases both owned processes',
  { skip: process.platform !== 'linux', timeout: 12_000 },
  () => exerciseCleanup('success')
);
