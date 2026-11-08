// Phase 4: scripts/policy.py (validator and SQL generator), policies/kube-resolve/{policy.yaml,schema.json} and a made-up
// second application that proves nothing in the script is specific to kube-resolve.
// Needs python3 with PyYAML and jsonschema (Debian/Ubuntu: apt install python3-yaml python3-jsonschema).
//   node --test tests/unit/policy-file.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const run = (...args) => spawnSync('python3', [path.join(ROOT, 'scripts', 'policy.py'), ...args], { encoding: 'utf8' });
const fx = (n) => path.join(ROOT, 'tests', 'fixtures', 'policy', n + '.yaml');
const REAL = path.join(ROOT, 'policies', 'kube-resolve', 'policy.yaml');
const DEMO = path.join(ROOT, 'tests', 'fixtures', 'policy-apps', 'demo');
const demo = (cmd, ...extra) => run(cmd, '--app', 'demo', '--schema', path.join(DEMO, 'schema.json'), ...extra);
const tmp = (name, text) => { const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kr-policy-')), name); fs.writeFileSync(p, text); return p; };

// ---------------------------------------------------------------- the real policy
test('the real policies/kube-resolve/policy.yaml is valid, and it is the default file', () => {
  assert.equal(run('validate', REAL).status, 0);
  const r = run('validate');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /is valid for application kube-resolve/);
});

const BAD = {
  'unknown-key': /Additional properties are not allowed \('surprise' was unexpected\)/,
  'missing-key': /'verify' is a required property/,
  'statefulset': /allowed_workloads\[0\]\.workloads\[1\]: must be deployment\/<name>/,
  'delete-pvc-action': /actions: only restart, scale, rollback and diagnostic_job can ever be automated/,
  'bad-mode': /actions\.restart\.mode: 'yolo' is not one of/,
  'negative-cooldown': /cooldown_minutes: -1 is less than the minimum of 0/,
  'zero-attempts': /max_attempts: 0 is less than the minimum of 1/,
  'fractional-attempts': /max_attempts: 1\.5 is not of type 'integer'/,
  'boolean-as-number': /max_attempts: True is not of type 'integer'/,
  'undefined-proposal': /alert_actions\.PodPending: refers to 'scale', which is not defined under actions/,
  'unknown-alert-type': /alert_actions: unknown alert type/,
  'bad-kill-switch': /kill_switch\.enabled: 'no' is not of type 'boolean'/,
  'bad-category': /blocked_categories\[0\]: 'network' is not one of/,
  'bad-namespace': /allowed_workloads\[1\]\.namespace: must be a plain namespace name/,
  'namespace-pattern': /allowed_workloads\[1\]\.namespace: must be a plain namespace name: patterns are not allowed here/,
  'extra-field': /allowed_workloads\[0\]: Additional properties are not allowed \('everything' was unexpected\)/,
  'old-workload-key': /`workload` was renamed to `workloads` and is now a list/,
  'bad-approver': /approvers\[0\]: must be a Slack member ID/,
  'short-stale': /escalation\.stale_minutes: 2 is less than the minimum of 5/,
  'duplicate-approver': /approvers: \['U024BE7LH', 'U024BE7LH'\] has non-unique elements/,
  'empty-workloads': /allowed_workloads\[0\]\.workloads: \[\] (is too short|should be non-empty)/,
  'workloads-not-list': /workloads: 'deployment\/chaos-app' is not of type 'array'/,
  'bare-star': /workloads\[1\]: must be deployment\/<name>.*at least 3 literal characters/,
  'short-pattern': /workloads\[1\]: must be deployment\/<name>/,
  'double-star': /workloads\[1\]: must be deployment\/<name>.*no \*\*/,
  'bad-chars': /workloads\[1\]: must be deployment\/<name>/,
  'uppercase': /workloads\[1\]: must be deployment\/<name>/,
  'path-escape': /workloads\[1\]: must be deployment\/<name>/,
  'short-verify': /verify\.poll_seconds: 1 is less than the minimum of 5/,
  'not-a-mapping': /<top level>: \['just', 'a', 'list'\] is not of type 'object'/,
  'duplicate-key': /duplicate key 'dry_run': it would silently override the first one/,
  'yes-is-not-a-boolean': /dry_run\.enabled: 'yes' is not of type 'boolean'/,
  'octal-looking': /verify\.poll_seconds: '12:30' is not of type 'integer'/,
};
for (const [name, re] of Object.entries(BAD)) {
  test(`validator rejects ${name}`, () => {
    const r = run('validate', fx(name));
    assert.equal(r.status, 1, 'should have been rejected: ' + r.stdout);
    assert.match(r.stderr, re);
    assert.doesNotMatch(r.stderr, /Traceback/);
  });
}

test('exact names and patterns with * are accepted', () => {
  assert.equal(run('validate', fx('glob-ok')).status, 0);
});

test('a file that is not YAML is reported, not a stack trace', () => {
  const r = run('validate', fx('broken-syntax'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cannot read/);
  assert.doesNotMatch(r.stderr, /Traceback/);
});

test('several problems are all listed at once', () => {
  const r = run('validate', tmp('multi.yaml', 'dry_run: {enabled: maybe}\nsurprise: 1\n'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Additional properties are not allowed \('surprise' was unexpected\)/);
  assert.match(r.stderr, /dry_run\.enabled/);
  assert.match(r.stderr, /'actions' is a required property/);
});

// ---------------------------------------------------------------- reading rules
test('an unquoted date stays text (it does not crash and is not a date object)', () => {
  assert.equal(run('validate', fx('date-value')).status, 0);
  const r = run('sql', fx('date-value'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"reason": "2026-11-01"/);
});

test('yes, no, on, off stay text; .inf and .nan are text, not numbers', () => {
  const src = fs.readFileSync(REAL, 'utf8').replace('reason: ""', 'reason: no');
  const r = run('sql', tmp('p.yaml', src));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"reason": "no"/);
  const inf = run('sql', tmp('p2.yaml', fs.readFileSync(REAL, 'utf8').replace('reason: ""', 'reason: .inf')));
  assert.match(inf.stdout, /"reason": ".inf"/);
});

test('a key that is not text is refused', () => {
  const r = run('validate', tmp('p.yaml', fs.readFileSync(REAL, 'utf8') + '\n1: one\n'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /key 1 must be text/);
});

test('YAML that would build Python objects is refused', () => {
  const r = run('validate', tmp('p.yaml', 'dry_run: !!python/object/apply:os.system ["echo hi"]\n'));
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stderr, /Traceback/);
});

// ---------------------------------------------------------------- sql for kube-resolve
test('sql: one upsert per key, the kill switch only when missing, stale rows of this app deleted, nothing else touched', () => {
  const r = run('sql', REAL);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('INSERT'));
  assert.equal(lines.length, 10);
  for (const l of lines) assert.match(l, /^INSERT INTO policy_config \(app, key, value\) VALUES \('kube-resolve', /);
  const ks = lines.find((l) => l.includes("'kill_switch'"));
  assert.match(ks, /ON CONFLICT \(app, key\) DO NOTHING/);
  for (const l of lines.filter((x) => x !== ks)) assert.match(l, /ON CONFLICT \(app, key\) DO UPDATE SET value = EXCLUDED\.value/);
  const del = r.stdout.split('\n').filter((l) => l.startsWith('DELETE'));
  assert.equal(del.length, 1);
  assert.match(del[0], /^DELETE FROM policy_config WHERE app = 'kube-resolve' AND key NOT IN \(.*'kill_switch'.*\);$/);
  assert.match(r.stdout, /^BEGIN;$/m);
  assert.match(r.stdout, /^COMMIT;$/m);
  for (const l of r.stdout.split('\n').filter((x) => x && !x.startsWith('--'))) assert.match(l, /^(BEGIN;|COMMIT;|INSERT INTO policy_config |DELETE FROM policy_config WHERE app = )/);
});

test('sql: an apostrophe in a value cannot break out of the string literal', () => {
  const src = fs.readFileSync(REAL, 'utf8').replace('reason: ""', `reason: "it's frozen'; DROP TABLE incidents; --"`);
  const r = run('sql', tmp('p.yaml', src));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /it''s frozen''; DROP TABLE incidents; --/);
});

test('sql: no sql is printed for an invalid file', () => {
  const r = run('sql', fx('statefulset'));
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
});

test('the default policy keeps dry-run on and the kill switch off', () => {
  const r = run('sql', REAL);
  assert.match(r.stdout, /'dry_run', '\{"enabled": true\}'/);
  assert.match(r.stdout, /'kill_switch', '\{"enabled": false, "reason": ""\}'/);
});

// ---------------------------------------------------------------- a second application: nothing is kube-resolve specific
test('a made-up second application validates against its own schema', () => {
  const r = demo('validate', path.join(DEMO, 'policy.yaml'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /is valid for application demo/);
});

test('second application: sql is scoped to its own app name, keeps its own protected key', () => {
  const r = demo('sql', path.join(DEMO, 'policy.yaml'));
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('INSERT'));
  assert.equal(lines.length, 4);
  for (const l of lines) assert.match(l, /VALUES \('demo', /);
  assert.match(lines.find((l) => l.includes("'pause'")), /DO NOTHING/);
  assert.match(lines.find((l) => l.includes("'rate_limits'")), /DO UPDATE/);
  assert.match(r.stdout, /DELETE FROM policy_config WHERE app = 'demo' AND key NOT IN \('channels', 'pause', 'rate_limits', 'routes'\);/);
  assert.ok(!/kube-resolve/.test(r.stdout.replace(/--.*\n/g, '')));
});

test('second application: references between its own headings are checked (x-references)', () => {
  const src = fs.readFileSync(path.join(DEMO, 'policy.yaml'), 'utf8').replace('critical: slack', 'critical: pager');
  const r = demo('validate', tmp('d.yaml', src));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /routes\.critical: refers to 'pager', which is not defined under channels/);
});

test('the two applications do not accept each other\'s files', () => {
  assert.equal(run('validate', path.join(DEMO, 'policy.yaml')).status, 1);          // demo file, kube-resolve schema
  assert.equal(demo('validate', REAL).status, 1);                                    // kube-resolve file, demo schema
});

test('a new heading needs a schema entry and then no change to the script', () => {
  const policy = fs.readFileSync(path.join(DEMO, 'policy.yaml'), 'utf8') + 'quiet_hours:\n  start: 22\n  end: 6\n';
  const file = tmp('d.yaml', policy);
  const before = demo('validate', file);
  assert.equal(before.status, 1);
  assert.match(before.stderr, /Additional properties are not allowed \('quiet_hours' was unexpected\)/);
  const schema = JSON.parse(fs.readFileSync(path.join(DEMO, 'schema.json'), 'utf8'));
  schema.properties.quiet_hours = { type: 'object', required: ['start', 'end'], properties: { start: { type: 'integer', minimum: 0, maximum: 23 }, end: { type: 'integer', minimum: 0, maximum: 23 } } };
  const schemaFile = tmp('schema.json', JSON.stringify(schema));
  const after = run('sql', '--app', 'demo', '--schema', schemaFile, file);
  assert.equal(after.status, 0, after.stderr);
  assert.match(after.stdout, /'quiet_hours', '\{"end": 6, "start": 22\}'/);
  assert.match(after.stdout, /NOT IN \(.*'quiet_hours'.*\)/);
});

// ---------------------------------------------------------------- usage and schema problems exit 2
test('usage and schema problems are reported with exit code 2', () => {
  let r = run('validate', '--app', 'Bad_App');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--app must be lowercase letters/);
  r = run('validate', '--app', 'no-such-app');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot use the schema .*no-such-app/);
  r = run('validate', '--schema', tmp('s.json', '{not json'), REAL);
  assert.equal(r.status, 2);
  r = run('validate', '--schema', tmp('s.json', '{"type": "no-such-type"}'), REAL);
  assert.equal(r.status, 2);
  r = run('explode');
  assert.equal(r.status, 2);
  const bad = JSON.parse(fs.readFileSync(path.join(DEMO, 'schema.json'), 'utf8')); bad['x-seed-keep-existing'] = ['not_a_key'];
  r = demo('validate', path.join(DEMO, 'policy.yaml').replace('policy.yaml', 'policy.yaml'));
  assert.equal(r.status, 0);
  r = run('validate', '--app', 'demo', '--schema', tmp('s.json', JSON.stringify(bad)), path.join(DEMO, 'policy.yaml'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /x-seed-keep-existing must list keys that the schema defines/);
});
