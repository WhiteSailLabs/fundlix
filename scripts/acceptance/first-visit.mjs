import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function blank(exhibit = 'ivv') {
  check(['ivv', 'savings'].includes(exhibit));
  return {
    exhibit,
    version: null,
    visits: Array.from({ length: 5 }, (_, i) => ({
      slot: i + 1,
      eligible: null,
      language: null,
      device: null,
      opened: null,
      evidence: null,
      explained: null,
      repeated: null,
      seconds: null,
      blocker: null,
      help: null
    }))
  };
}

function check(condition) {
  if (!condition) throw new TypeError('Invalid observation');
}

export function summarize(study) {
  const template = blank();
  const keys = (row) => Object.keys(row).sort().join(',');
  check(keys(study) === keys(template));
  check(['ivv', 'savings'].includes(study.exhibit));
  check(Array.isArray(study.visits) && study.visits.length === 5);
  const slots = new Set();
  const steps = [null, 'entry', 'language', 'location', 'interpretation', 'replay', 'other'];
  const rows = study.visits;
  for (const row of rows) {
    check(keys(row) === keys(template.visits[0]));
    check(Number.isInteger(row.slot) && row.slot >= 1 && row.slot <= 5 && !slots.has(row.slot));
    slots.add(row.slot);
    for (const key of ['eligible', 'opened', 'evidence', 'explained', 'repeated'])
      check([null, true, false].includes(row[key]));
    check([null, 'en', 'zh-CN'].includes(row.language));
    check([null, 'mobile', 'desktop', 'tablet'].includes(row.device));
    check(steps.includes(row.blocker) && [...steps, 'none'].includes(row.help));
    check(row.seconds === null || (Number.isFinite(row.seconds) && row.seconds >= 0));
    if (row.evidence) check(row.opened === true);
    if (row.explained || row.repeated || row.seconds !== null) check(row.evidence === true);
  }
  const observed = rows.some((row) =>
    Object.entries(row).some(([key, value]) => key !== 'slot' && value !== null)
  );
  check(
    (!observed && study.version === null) ||
      (typeof study.version === 'string' && /^[0-9a-f]{64}$/.test(study.version))
  );
  const eligible = rows.filter((r) => r.eligible === true);
  const independent = eligible.filter((r) => r.evidence && r.explained && r.help === 'none');
  const decided = eligible.filter(
    (r) =>
      r.opened === false ||
      r.evidence === false ||
      r.explained === false ||
      (r.help !== null && r.help !== 'none') ||
      (r.explained && r.help === 'none')
  );
  const ivv = study.exhibit === 'ivv';
  return {
    exhibit: study.exhibit,
    version: study.version,
    eligible: eligible.length,
    opened: eligible.filter((r) => r.opened).length,
    evidence: eligible.filter((r) => r.evidence).length,
    independent: independent.length,
    reproduced: independent.filter((r) => r.repeated).length,
    within30: ivv
      ? eligible.filter(
          (r) => r.evidence && r.help === 'none' && r.seconds !== null && r.seconds <= 30
        ).length
      : null,
    outcome: !observed
      ? 'unobserved'
      : !ivv
        ? 'separate'
        : decided.length !== 5
          ? 'incomplete'
          : independent.length >= 4
            ? 'met'
            : 'missed'
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, exhibit, ...extra] = process.argv.slice(2);
    check(!extra.length && (mode === undefined || mode === '--blank'));
    const data =
      mode === '--blank' ? blank(exhibit) : summarize(JSON.parse(readFileSync(0, 'utf8')));
    console.log(JSON.stringify(data, null, 2));
  } catch {
    console.error(
      'Invalid observation file. Check the version, five slots, allowed fields and sequence.'
    );
    process.exitCode = 1;
  }
}
