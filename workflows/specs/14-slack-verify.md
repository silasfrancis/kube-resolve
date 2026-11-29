# 14 slack-verify

## Purpose

The one shared check that a request really came from Slack. It rebuilds the string Slack signed, computes its HMAC with the signing secret, and compares it with the signature Slack sent, in constant time.

## Trigger

Execute Workflow, from `07` and `15`.

## Input and output

Input: `raw_body`, `timestamp`, `signature`. Output: the envelope; `error` is one of `empty_body`, `bad_timestamp`, `stale_timestamp`, `bad_signature_format`, `bad_signature`.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Prepare | Code | Builds `v0:<timestamp>:<raw body>`, rejects an empty body, a bad timestamp, a timestamp more than five minutes from now and a malformed signature. | `workflows/code/13-slack-verify-prepare.js` |
| HMAC | Crypto | Crypto node: HMAC SHA-256 (hex) of that string, using the `slack-signing-secret` credential. |  |
| Compare | Code | Compares the computed signature with Slack's without stopping at the first difference, and returns the envelope. | `workflows/code/14-slack-verify-compare.js` |

## Connections

- Execute Workflow Trigger -> Prepare
- Prepare -> HMAC
- HMAC -> Compare

## Calls and called by

Calls: nothing.

Called by: `07 approval-callback`, `15 slack-investigate`.

## Reads and writes

Nothing outside the workflow. Uses the `slack-signing-secret` credential.

## Failure behaviour

Any problem returns `ok: false` with an error code; callers answer 401 or stop. The workflow's Error Workflow is `10 error-handler`.
