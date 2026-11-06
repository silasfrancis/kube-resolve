// Code node "Prepare"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 14 slack-verify. Step 1 of 2: build the string Slack signed and check what can be checked without the secret.
// Input : the Execute Workflow Trigger: raw_body (the body exactly as Slack sent it), timestamp (X-Slack-Request-Timestamp),
//         signature (X-Slack-Signature); an optional `now` ISO string makes it testable.
// Output: one item { ok, error, base, signature }. The Crypto node after this one (Action Hmac, its credential holds the
//         Slack signing secret) computes HMAC SHA256 (hex) of `base`; node "Compare" decides. When something is wrong the
//         item carries the placeholder base 'x' so the Crypto node still runs and "Compare" returns the error.
// Rules (Slack's documented scheme): base string is `v0:<timestamp>:<raw body>`; the timestamp must be within 5 minutes of
// now (a captured request cannot be replayed later); the signature must look like `v0=` plus 64 hex characters.
const MAX_AGE_SECONDS = 300;
const trig = $('Execute Workflow Trigger').first().json;
const now = trig.now ? Date.parse(trig.now) : Date.now();

const body = typeof trig.raw_body === 'string' ? trig.raw_body : '';
const ts = String(trig.timestamp ?? '').trim();
const sig = String(trig.signature ?? '').trim();

let error = null;
if (!body) error = 'empty_body';
else if (!/^\d{9,12}$/.test(ts)) error = 'bad_timestamp';
else if (Math.abs(now / 1000 - Number(ts)) > MAX_AGE_SECONDS) error = 'stale_timestamp';
else if (!/^v0=[0-9a-f]{64}$/.test(sig)) error = 'bad_signature_format';

return [{
  json: {
    ok: error === null,
    error,
    base: error === null ? `v0:${ts}:${body}` : 'x',
    signature: sig,
  },
}];
