import test from 'node:test'
import assert from 'node:assert/strict'
import { parseClaim, runIntake, marker } from './claim-intake.mjs'

const repo = 'hpoenixf/fundlix'
const clean = () => ({
  action: 'created',
  repository: { full_name: repo },
  issue: { number: 17 },
  comment: { id: 99, body: '/claim', user: { login: 'new-reader', type: 'User' } },
  sender: { login: 'new-reader', type: 'User' },
})
function fixture(options = {}) {
  const calls = [], notes = []
  const { labels = ['good first issue'], assignees = [], assigned = [], markerExists = true } = options
  return { calls, notes, repo, note: msg => notes.push(msg), api: async (path, req) => {
    calls.push([path, req])
    if (req?.method === 'POST') return []
    if (path.includes('/labels/')) return markerExists ? { name: marker } : null
    if (path.includes('?')) return assigned
    return { state: 'open', assignees, labels: labels.map(name => ({ name })) }
  } }
}

test('plain claim marks only an existing review label and identifies original comment', async () => {
  const f = fixture()
  assert.equal(await runIntake(clean(), f), 'marked')
  assert.deepEqual(f.calls.at(-1), [
    '/repos/hpoenixf/fundlix/issues/17/labels',
    { method: 'POST', body: { labels: [marker] } }
  ])
  assert.match(f.notes.at(-1), /#issuecomment-99.*not approval or assignment/)
})

test('malformed commands, PR comments, bots and untrusted author strings never call GitHub', async () => {
  for (const mutate of [
    e => { e.issue.pull_request = {} },
    e => { e.action = 'edited' },
    e => { e.comment.body = '/claim\n${{ secrets.GITHUB_TOKEN }}' },
    e => { e.comment.body = '/claim @someone' },
    e => { e.comment.body = '`/claim`' },
    e => { e.comment.user.type = 'Bot' },
    e => { e.sender.login = 'different-user' },
    e => { e.comment.user.login = e.sender.login = 'name](https://example.com)' },
  ]) {
    const e = clean(); mutate(e)
    assert.equal(parseClaim(e), null)
    const f = fixture()
    await runIntake(e, f); assert.equal(f.calls.length, 0)
  }
})

test('excluded labels, current assignment, another assignment and duplicates never update metadata', async () => {
  for (const [options, reason] of [
    [{ labels: ['good first issue', 'security'] }, 'not-intake-eligible'],
    [{ labels: ['help wanted'] }, 'not-intake-eligible'],
    [{ assignees: [{ login: 'other-reader' }] }, 'already-assigned'],
    [{ assigned: [{ state: 'open', assignees: [{ login: 'NEW-READER' }] }] }, 'existing-assignment-review'],
  ]) {
    const f = fixture(options)
    assert.equal(await runIntake(clean(), f), reason)
    assert.equal(f.calls.length, 2)
    assert.equal(f.calls.some(([,req]) => req?.method === 'POST'), false)
  }
})

test('ai-friendly without the newcomer label is not actionable', async () => {
  const f = fixture({ labels: ['ai-friendly'], markerExists: false })
  assert.equal(await runIntake(clean(), f), 'not-intake-eligible')
  assert.equal(f.calls.some(([,req]) => req?.method === 'POST'), false)
})

function autoFixture(intake = {}) {
  const calls = [], notes = []
  let assignees = []
  let replied = false
  const issue = {
    state: 'open',
    labels: ['good first issue', ...(intake.priority ? [] : ['claim:auto']), ...(intake.priority ? ['first-time-priority'] : [])].map(name => ({ name })),
    created_at: intake.createdAt,
    body: intake.body ?? '**Build / 实际功能**\n\n> **Claiming / 认领**: Open to everyone from publication. Comment before working and wait for a maintainer to confirm; one active claim per person.',
  }
  const e = clean()
  if (intake.command) e.comment.body = intake.command
  if (intake.claimAt) e.comment.created_at = intake.claimAt
  if (intake.plain) issue.labels = [{name: 'good first issue'}]
  if (intake.marked) issue.labels.push({name: marker})
  return { calls, notes, event: e, repo, note: msg => notes.push(msg), api: async (path, req) => {
    calls.push([path, req])
    if (req?.method === 'POST' && path.endsWith('/assignees')) {
      assignees = [{ login: intake.wrongAssignee ? 'someone-else' : e.comment.user.login }]
      return {}
    }
    if (req?.method === 'POST' && path.endsWith('/comments')) { replied = true; return {} }
    if (path.includes('/comments?')) return intake.comments ?? [e.comment, ...(replied ? [{ body: '<!-- fundlix-claim-approved:99 -->', user: { type: 'Bot' } }] : [])]
    if (path.startsWith('/search/issues?')) {
      assert.equal(new URL(path, 'https://api.github.com').searchParams.get('q'), 'repo:hpoenixf/fundlix is:pr is:merged author:new-reader')
      if (intake.searchError) throw new Error('HTTP 503')
      return 'search' in intake ? intake.search : { incomplete_results: false, total_count: 0, items: [] }
    }
    if (path.includes('/timeline?')) return intake.timeline === undefined ? [] : intake.timeline
    if (path.includes('/pulls?')) return intake.pulls ?? []
    if (path.includes('?state=')) return intake.assigned ?? []
    if (path.includes('/labels/')) return null
    return { ...issue, assignees }
  } }
}

test('opt-in Build can assign exactly one reader and verify readback before one fixed response', async () => {
  const f = autoFixture()
  assert.equal(await runIntake(clean(), f), 'approved')
  const writes = f.calls.filter(([,r]) => r?.method === 'POST')
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[0][1].body, { assignees: ['new-reader'] })
  assert.match(writes[1][1].body.body, /^可以开发。.*\n.*\nYou can start\./)
  assert.match(writes[1][1].body.body, /<!-- fundlix-claim-approved:99 -->$/)
  assert.equal(await runIntake(clean(), f), 'already-assigned')
  assert.equal(f.calls.filter(([,r]) => r?.method === 'POST').length, 2)
})

test('opt-in never replies on protected, competing, linked/draft PR or incomplete facts', async () => {
  for (const condition of [
    { comments: [clean().comment, { id: 100, body: 'I already started', user: { type: 'User', login: 'other-reader' } }] },
    { timeline: [{ event: 'cross-referenced' }] },
    { timeline: null },
    { pulls: [{ title: 'Draft: fixes #17', draft: true, user: { login: 'another' } }] },
    { pulls: [{ title: 'FLX-17: already being built', draft: true, user: { login: 'another' } }] },
  ]) {
    const f = autoFixture(condition)
    await runIntake(clean(), f)
    assert.equal(f.calls.some(([,r]) => r?.method === 'POST'), false)
  }
})

test('assignment readback mismatch does not post approval or silently unassign', async () => {
  const f = autoFixture({ wrongAssignee: true })
  assert.equal(await runIntake(clean(), f), 'assignment-needs-review')
  assert.equal(f.calls.filter(([,r]) => r?.method === 'POST').length, 1)
})

test('the Build template used on current public issues is recognized without renumbering', async () => {
  const f = autoFixture({
    body: '**Task type / 任务类型:** Build / 实际功能\n\n### Claiming / 认领\nOpen to everyone from the start. / 发布即面向所有贡献者。 Comment `/claim` and wait for maintainer confirmation; one active claim per person.\n\nSynthetic fixture only.'
  })
  assert.equal(await runIntake(clean(), f), 'approved')
})

test('a first-time priority issue approves a newcomer without the Build opt-in', async () => {
  const f = autoFixture({
    priority: true,
    body: '**Task type / 任务类型:** AI-friendly maintenance / 欢迎 AI 辅助维护\n\n### Claiming / 认领\nFirst-time contributors have priority until the stated deadline.',
  })
  assert.equal(await runIntake(clean(), f), 'approved')
  const writes = f.calls.filter(([, r]) => r?.method === 'POST')
  assert.equal(writes.length, 2)
  assert.match(writes[1][1].body.body, /You can start/)
})

test('priority intake never assigns or approves returning or uncertain applicants, or collisions', async () => {
  for (const options of [
    { search: { incomplete_results: false, total_count: 1, items: [{}] } },
    { search: { incomplete_results: true, total_count: 0, items: [] } },
    { search: { incomplete_results: false, items: [] } },
    { searchError: true },
    { search: null },
    { pulls: [{ title: 'Draft fixes #17', user: { login: 'another' }, draft: true }] },
    { comments: [clean().comment, { body: 'I already started', id: 100, user: { type: 'User', login: 'another' } }] },
  ]) {
    const f = autoFixture({ priority: true, ...options })
    assert.equal(await runIntake(clean(), f), 'summary-only')
    assert.equal(f.calls.some(([, r]) => r?.method === 'POST'), false)
  }
})

test('plain starter needs no template; old commands do not reserve an issue', async () => {
  for (const command of ['claim','/claim','/assign']) {
    const e = clean(); e.comment.body = command
    const other = {...e.comment, id: 88, user: {login:'former-reader', type:'User'}}
    const f = autoFixture({ plain:true, command, comments: [other, e.comment] })
    assert.equal(await runIntake(e, f), 'approved')
    assert.equal(await runIntake({...e, comment:other, sender:other.user}, f), 'already-assigned')
    assert.equal(f.calls.filter(([,r])=>r?.method==='POST').length, 2)
  }
})

test('a previous review label does not reserve an otherwise eligible unassigned starter', async () => {
  const event = clean()
  event.comment.body = 'claim'
  const prior = {...event.comment, id: 88, user: {login: 'former-reader', type: 'User'}}
  const eligible = autoFixture({plain: true, marked: true, command: 'claim', comments: [prior, event.comment]})
  assert.equal(await runIntake(event, eligible), 'approved')
  assert.equal(eligible.calls.filter(([, r]) => r?.method === 'POST').length, 2)
  const held = autoFixture({plain: true, marked: true, command: 'claim', comments: [event.comment], timeline: [{event: 'connected'}]})
  assert.equal(await runIntake(event, held), 'already-marked')
  assert.equal(held.calls.filter(([, r]) => r?.method === 'POST').length, 0)
})

const explicitPriority = (deadline = '2026-12-20 19:31 Asia/Shanghai (UTC+08:00)') =>
  '**AI-friendly maintenance / 欢迎 AI 辅助的维护任务**\n\n> **Claiming / 认领**: First-time Fundlix contributors only until **`' + deadline +
  '`**. A first-time contributor has no PR previously merged into Fundlix. If this issue is still unclaimed at the deadline, anyone may claim it.'
const publishedPriority = '**Task type / 任务类型:** Easy / 简单 · AI-friendly\n\n### Claiming / 认领\n' +
  'First-time Fundlix contributors have priority for 48 hours after creation. After that, an unclaimed issue opens to everyone. Post a standalone `/claim` and wait for confirmation; one active starter issue per contributor. / 创建起 48 小时内，新贡献者优先；到期仍未认领则对所有人开放。单独留言 `/claim` 并等确认。'
const priorMerge = { incomplete_results: false, total_count: 1, items: [{}] }

test('optional priority label cannot bypass a prose-defined future deadline', async () => {
  for (const body of [explicitPriority(), publishedPriority,
    '**Task type / 任务类型:** AI-friendly maintenance / 欢迎 AI 辅助维护\n\n### Claiming / 认领\nFirst-time contributors (no merged Fundlix PR) have priority until **2026-12-20 19:31 Beijing time (UTC+08:00)**. / 首次贡献者优先至北京时间 2026-12-20 19:31。']) {
    const f = autoFixture({plain: true, body, createdAt: '2026-12-18T11:29:17Z', claimAt: '2026-12-20T11:00:00Z', search: priorMerge})
    assert.equal(await runIntake(f.event, f), 'summary-only')
    assert.ok(f.calls.some(([path]) => path.startsWith('/search/issues?')))
    assert.equal(f.calls.some(([, r]) => r?.method === 'POST'), false)
    const fresh = autoFixture({plain: true, body, createdAt: '2026-12-18T11:29:17Z', claimAt: '2026-12-20T11:00:00Z'})
    assert.equal(await runIntake(fresh.event, fresh), 'approved')
    assert.ok(fresh.calls.some(([path])=>path.startsWith('/search/issues?')))
  }
})

test('after the precise prose deadline the old priority label is only a cue', async () => {
  for (const [body, claimAt] of [[explicitPriority(), '2026-12-20T11:31:00Z'],
    [publishedPriority, '2026-12-20T11:29:17Z']]) {
    const f = autoFixture({priority: true, body, createdAt:'2026-12-18T11:29:17Z', claimAt, search: priorMerge})
    assert.equal(await runIntake(f.event, f), 'approved')
    assert.equal(f.calls.some(([path])=>path.startsWith('/search/issues?')), false)
  }
})

test('unresolved or invalid priority timestamps do not approve a returning contributor', async () => {
  for (const [body, createdAt, claimAt] of [
    [explicitPriority('2026-02-30 19:31 Asia/Shanghai (UTC+08:00)'), '2026-12-18T11:29:17Z', '2026-12-20T11:31:00Z'],
    [publishedPriority, undefined, '2026-12-20T11:31:00Z'],
    [explicitPriority(), '2026-12-18T11:29:17Z', undefined],
    [publishedPriority, '2026-12-18T11:29:17Z', '2026-12-18T11:00:00Z'],
  ]) {
    const f = autoFixture({plain: true, body, createdAt, claimAt, search: priorMerge})
    assert.equal(await runIntake(f.event, f), 'summary-only')
    assert.equal(f.calls.some(([,r])=>r?.method==='POST'), false)
  }
})
