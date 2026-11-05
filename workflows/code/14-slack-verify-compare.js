// Code node "Compare"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 14 slack-verify. Step 2 of 2: compare the signature Slack sent with the one the Crypto node computed.
// Input : the Crypto node (property `computed` = hex HMAC SHA256) and the node "Prepare" (ok, error, signature).
// Output: the workflow envelope { ok, data, error }. error is one of secret_not_configured, empty_body, bad_timestamp,
//         stale_timestamp, bad_signature_format (from Prepare) or bad_signature.
// The comparison looks at every character whatever the first difference is (no early exit), so its duration does not
// tell an attacker how much of a guessed signature was right.
const prep = $('Prepare').first().json;
if (!prep.ok) return [{ json: { ok: false, data: null, error: prep.error } }];

const computed = String($input.first().json.computed ?? '').toLowerCase();
const expected = 'v0=' + computed;
const given = String(prep.signature);

let diff = expected.length ^ given.length;
const n = Math.max(expected.length, given.length);
for (let k = 0; k < n; k++) diff |= (expected.charCodeAt(k) || 0) ^ (given.charCodeAt(k) || 0);

const same = diff === 0 && computed.length === 64;
return [{ json: { ok: same, data: null, error: same ? null : 'bad_signature' } }];
