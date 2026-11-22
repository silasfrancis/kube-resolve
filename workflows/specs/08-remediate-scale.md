# `08 remediate-scale`, the `16 remediate` router, and `09 verify` for more than restart

Scale follows the restart pattern (spec 04): guards in the database, one guarded request, a dry-run branch, verify afterwards.
What is different:
- The target is **computed from the live Deployment**, never taken from the AI or from an approval: `to = from + step`, raised to `min_replicas`, cut at `max_replicas`. Scaling **down** is never automated.
- The database guard checks the numbers again (`bad_params`, `replicas_out_of_bounds`, `no_scale_change`, `step_too_large`), so a bug in a Code node cannot scale past the policy.
- The write is a merge patch on the Deployment's **scale subresource** (`k8s-remediate` already has `patch` on `deployments/scale`).
- An approval for `scale` means "scale this workload up by one step, within the limits, when it runs". The target number is worked out at that moment, so it is not shown in Slack (known limit).

## 1. Policy (paste by hand, then re-seed)
Copy `policies/kube-resolve/schema.json` over yours (it adds `min_replicas`, `max_replicas`, `step` and requires them for `scale`).
In `policies/kube-resolve/policy.yaml`, under `actions:`, after the `restart:` block, add:
```yaml
  # Scale up by `step` replicas at a time, never above max_replicas (and never below min_replicas). The bounds are
  # enforced by the database guard as well. Scaling down is never automated.
  scale:
    enabled: true
    mode: approval
    cooldown_minutes: 10
    max_attempts: 2
    min_replicas: 1
    max_replicas: 4
    step: 1
    blocked_categories: [app_error, config, deployment, storage, scheduling]
```
Then `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`. No alert type maps to `scale` in this test (the saturation alert in `08b-saturation-alert.md` maps `HighCPU` to it), so nothing scales on its own.

## 2. Query
`workflows/sql/action-request.sql` (changed: the scale checks) replaces the query in `Request action` of `08 remediate-restart` **and** is used by the new workflow. `workflows/sql/incident-target.sql` is new.
Open `08 remediate-restart`, node `Request action`, paste the new `action-request.sql`, save. (Its parameters do not change.)

## 3. New workflow `08 remediate-scale`
| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `requested_by` (String), `approval_id` (String, optional) |
| 2 | `Config` | Execute Workflow | `13 config`, wait on |
| 3 | `Load target` | Postgres | `workflows/sql/incident-target.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` |
| 4 | `Read deployment` | HTTP Request | GET `{{ 'https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/' + encodeURIComponent($json.namespace) + '/deployments/' + encodeURIComponent(String($json.workload).split('/')[1]) }}`, credential `k8s-diagnose`, Response Autodetect, Include Response Headers and Status on, Never Error on, Timeout 8000, Retry On Fail on (Max Tries 2) |
| 5 | `Plan scale` | Code, Run Once for All Items | paste `workflows/code/21-remediate-scale-plan.js` |
| 6 | `Request action` | Postgres | `workflows/sql/action-request.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id, 'scale', $('Plan scale').item.json.params_json, $('Execute Workflow Trigger').item.json.requested_by ?? 'policy', $('Execute Workflow Trigger').item.json.approval_id ?? ''] }}` |
| 7 | `Build scale request` | Code | paste `workflows/code/22-remediate-scale-request.js` |
| 8 | `Skipped?` | IF | `{{ $json.skip }}` is true. True goes to `Return skipped` |
| 9 | `Dry run?` | IF | `{{ $json.dry_run }}` is true. True goes to `Finish dry run` |
| 10 | `Scale` | HTTP Request | after the false branch of 9. PATCH `{{ $json.scale_url }}`, credential **`k8s-remediate`**, Send Headers: `Content-Type` = `application/merge-patch+json`; Send Body on, Body Content Type Raw, Content Type `application/merge-patch+json`, Body `{{ $json.patch_body_json }}`; Never Error on, Include Response Headers and Status on, Timeout 8000, **Retry On Fail off** |
| 11 | `Evaluate patch` | Code | paste `workflows/code/23-remediate-scale-result.js` |
| 12 | `Finish action` | Postgres | `workflows/sql/action-finish.sql`, Query Parameters `{{ [$json.action_id, $json.outcome, $json.result_json] }}` |
| 13 | `Succeeded?` | IF | `{{ $('Evaluate patch').item.json.outcome }}` is equal to `succeeded`. True goes to `Verify`, false to `Return failed` |
| 14 | `Verify` | Execute Workflow | `09 verify`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').item.json.incident_id) }}`, `action_id` = `{{ Number($('Evaluate patch').item.json.action_id) }}` |
| 15 | `Finish dry run` | Postgres | `workflows/sql/action-finish.sql`, Query Parameters `{{ [$('Build scale request').item.json.action_id, 'succeeded', JSON.stringify({ dry_run: true, would_patch: $('Build scale request').item.json.scale_url, body: $('Build scale request').item.json.patch_body_json, from_replicas: $('Build scale request').item.json.from, to_replicas: $('Build scale request').item.json.to })] }}`. Then `Return dry run` |
| 16 | `Return skipped`, `Return dry run`, `Return failed`, `Return` | Code | exactly as in `08 remediate-restart` (envelope `{ ok, data, error }`; skipped: `data: { skipped: true, reason }`; failed: `ok: false, error: 'scale failed'`) |

Set the **Error workflow** to `10 error-handler` and publish.

## 4. Changes to `09 verify` (two pastes, no new nodes)
- `Init loop`: paste the new `workflows/code/11-verify-init.js` (adds `action_type` and `target_replicas`).
- `Evaluate`: paste the new `workflows/code/12-verify-evaluate.js`. For a restart nothing changes. For a scale the first check is `scale_applied` (the Deployment's replicas equal the target); the other four checks are the same.
An action type with no check yet (rollback, diagnostic job) can never be reported as recovered by mistake: it stays pending and ends as `deadline_exceeded`.

## 5. New workflow `16 remediate` (router, so `02` and `07` call one place)
| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `requested_by` (String), `approval_id` (String, optional), `action` (String) |
| 2 | `Which action?` | Switch | on `{{ $json.action }}`: `restart` to output 1, `scale` to output 2, fallback (Extra Output) to `Unknown action` |
| 3 | `Run restart` | Execute Workflow | `08 remediate-restart`, wait on, `incident_id` = `{{ Number($json.incident_id) }}`, `requested_by` = `{{ $json.requested_by }}`, `approval_id` = `{{ $json.approval_id ?? '' }}` |
| 4 | `Run scale` | Execute Workflow | `08 remediate-scale`, same three fields |
| 5 | `Unknown action` | Code | `return [{ json: { ok: false, data: null, error: 'unknown action: ' + String($json.action).slice(0, 40) } }];` |
The router ends there; the envelope of the branch that ran is what the caller receives. Error workflow `10`, publish.

## 6. Point `02` and `07` at the router
- `02 orchestrator`, node `Remediate restart`: change **Workflow** to `16 remediate` (refresh the fields), add `action` = `{{ $('Decide').item.json.data.action }}`, keep `incident_id` and `requested_by` = `policy`, rename the node `Remediate`. Connections and On Error: Continue stay.
- `07 approval-callback`, node 12 `Remediate restart`: change **Workflow** to `16 remediate`, add `action` = `{{ $('Decide').item.json.action_type }}`, keep the other fields, rename it `Remediate`.
Nothing else refers to the node's old name (checked in the Code snippets).

## 7. Test (dry run first, nothing touches the cluster)
Scale is reached through the cause `cpu` (`category_actions: cpu: scale`), so the way to test it is the saturation scenario in `08b-saturation-alert.md`. To try it without CPU load, temporarily set `category_actions: unknown: scale`, test, then put it back to `none`:
1. In `policy.yaml` set `category_actions: unknown: scale`, validate and seed.
2. In Slack: `/investigate workloads/chaos-app` (the default type is `DeploymentUnavailable`; use a Deployment whose diagnosis finds no cause).
3. Expect: policy says `needs_approval` (scale is in `approval` mode), a message with Approve and Reject, and after Approve a dry-run action `scale` with `would_patch` ending in `/scale`. If policy says `notify_only` the diagnosis category blocked it: report the reason shown.
4. `select action_type, status, dry_run, params, result from actions order by id desc limit 3;` shows `scale`, `succeeded`, `true`, `{"from": 1, "to": 2}`.
5. Optional real run: set `dry_run: enabled: false`, seed, repeat; watch `kubectl --context kind-kube-resolve -n workloads get deploy chaos-app` go to 2 replicas and the incident resolve; put it back with `kubectl ... scale deploy/chaos-app --replicas=1`, set `dry_run` true, put `category_actions: unknown` back to `none`, seed.
6. RBAC check: `kubectl --context kind-kube-resolve auth can-i patch deployments/scale -n workloads --as=system:serviceaccount:kube-resolve-system:n8n-remediate` must print `yes`.

## First-run checks (report the first that behaves differently)
- The PATCH on `/scale` with content type `application/merge-patch+json` answers 200 (415 means the Content-Type header or the body type is wrong).
- `Read deployment` returns `statusCode` 200 and `body.spec.replicas` (if it is 403 the `k8s-diagnose` credential cannot read deployments in that namespace).
- An Execute Workflow node inside the `Which action?` Switch receives the trigger fields (`$json.incident_id` and so on).
- After the real run, `Evaluate` in `09` shows `scale_applied: true` among the checks.
