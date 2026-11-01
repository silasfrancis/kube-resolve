// Phase 4: policies/policy.yaml and scripts/policy.py (needs python3 and PyYAML: apt install python3-yaml).
//   node --test tests/unit/policy-file.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const run = (...args) => spawnSync('python3', [path.join(ROOT, 'scripts', 'policy.py'), ...args], { encoding: 'utf8' });
const fx = (n) => path.join(ROOT, 'tests', 'fixtures', 'policy', n + '.yaml');

test('the real policies/policy.yaml is valid', () => {
  const r = run('validate', path.join(ROOT, 'policies', 'policy.yaml'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /is valid/);
});

const BAD = {
  'unknown-key': /unknown top-level key: surprise/,
  'missing-key': /missing top-level key: verify/,
  'statefulset': /must be deployment\/<name>/,
  'delete-pvc-action': /only \[.*restart.*\] can ever be automated/,
  'bad-mode': /actions\.restart\.mode must be one of/,
  'negative-cooldown': /cooldown_minutes must be a whole number >= 0/,
  'zero-attempts': /max_attempts must be a whole number >= 1/,
  'undefined-proposal': /alert_actions\.PodPending proposes scale, which is not defined under actions/,
  'unknown-alert-type': /alert_actions\.MadeUp: unknown alert type/,
  'bad-kill-switch': /kill_switch\.enabled must be true or false/,
  'bad-category': /blocked_categories must be a list of/,
  'bad-namespace': /namespace is not a valid name/,
  'extra-field': /needs exactly cluster, namespace and workload/,
  'short-verify': /verify needs deadline_minutes/,
  'not-a-mapping': /must be a mapping/,
};
for (const [name, re] of Object.entries(BAD)) {
  test(`validator rejects ${name}`, () => {
    const r = run('validate', fx(name));
    assert.equal(r.status, 1, 'should have been rejected');
    assert.match(r.stderr, re);
  });
}

test('a file that is not YAML is reported, not a stack trace', () => {
  const r = run('validate', fx('broken-syntax'));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /cannot read/);
  assert.doesNotMatch(r.stderr, /Traceback/);
});

test('several problems are all listed at once', () => {
  const tmp = path.join(require('node:os').tmpdir(), 'kr-policy-multi.yaml');
  fs.writeFileSync(tmp, 'dry_run: {enabled: maybe}\nsurprise: 1\n');
  const r = run('validate', tmp);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown top-level key: surprise/);
  assert.match(r.stderr, /dry_run\.enabled/);
  assert.match(r.stderr, /missing top-level key: actions/);
});

test('sql: one upsert per key, the kill switch is only ever inserted when missing, nothing else is touched', () => {
  const r = run('sql', path.join(ROOT, 'policies', 'policy.yaml'));
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('INSERT'));
  assert.equal(lines.length, 8);
  const ks = lines.find((l) => l.includes("'kill_switch'"));
  assert.match(ks, /ON CONFLICT \(key\) DO NOTHING/);
  for (const l of lines.filter((x) => x !== ks)) assert.match(l, /DO UPDATE SET value = EXCLUDED\.value/);
  assert.match(r.stdout, /^BEGIN;$/m);
  assert.match(r.stdout, /^COMMIT;$/m);
  // every non-comment line is BEGIN, COMMIT or an INSERT: no DELETE, DROP or TRUNCATE statement is ever generated
  for (const l of r.stdout.split('\n').filter((x) => x && !x.startsWith('--'))) assert.match(l, /^(BEGIN;|COMMIT;|INSERT INTO policy_config )/);
});

test('sql: an apostrophe in a value cannot break out of the string literal', () => {
  const tmp = path.join(require('node:os').tmpdir(), 'kr-policy-quote.yaml');
  const src = fs.readFileSync(path.join(ROOT, 'policies', 'policy.yaml'), 'utf8').replace('reason: ""', `reason: "it's frozen'; DROP TABLE incidents; --"`);
  fs.writeFileSync(tmp, src);
  const r = run('sql', tmp);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /it''s frozen''; DROP TABLE incidents; --/);
});

test('sql: no sql is printed for an invalid file', () => {
  const r = run('sql', fx('statefulset'));
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
});

test('the default policy keeps dry-run on and the kill switch off', () => {
  const r = run('sql', path.join(ROOT, 'policies', 'policy.yaml'));
  assert.match(r.stdout, /'dry_run', '\{"enabled": true\}'/);
  assert.match(r.stdout, /'kill_switch', '\{"enabled": false, "reason": ""\}'/);
});
