# `08 remediate-rollback`

Rollback does what `kubectl rollout undo` does, with no extra tools: take the pod template of the newest older ReplicaSet whose containers differ from the current ones,
remove its `pod-template-hash` label, and replace `/spec/template` of the Deployment with it (a JSON patch, which `k8s-remediate` already may send because it has `patch` on deployments).
Rules, all enforced by the database guard in `action-request.sql` and not by the AI:
- there must be an older revision to go back to (`no_previous_revision`);
- the current revision must be younger than `max_change_age_minutes` (default 60, `rollout_too_old`): an old revision is probably not the cause, so no rollback is offered;
- the usual guards (kill switch, allowlist, cooldown, max attempts, dry run).

## 1. Policy
The committed `policy.yaml` already has the `rollback` action and `category_actions: deployment: rollback`: a rollback is proposed when the diagnosis finds a `deployment` cause (a bad image, a stalled rollout, a recent change of image). The alert type does not matter, so `ImagePullBackOff`, `DeploymentUnavailable` and a crash caused by a new revision all end at the same decision.
Before anyone is asked to approve, the diagnosis records whether there is something to go back to (`hints.rollback`). With no earlier revision that has a different image, or a revision older than `max_change_age_minutes`, the decision is notify only (`no_previous_revision`, `rollout_too_old`). The database guard in `action-request.sql` checks the same again when the action is requested.
Then `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`.

## 2. Re-paste (changed since the scale workflow: they now cover restart, scale and rollback)
- `Request action` in `08 remediate-restart` and in `08 remediate-scale`: `workflows/sql/action-request.sql`
- `09 verify`: `Init loop` = `workflows/code/11-verify-init.js`, `Evaluate` = `workflows/code/12-verify-evaluate.js`

## 3. New workflow `08 remediate-rollback`
| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | `incident_id` (Number), `requested_by` (String), `approval_id` (String, optional) |
| 2 | `Load target` | Postgres | `workflows/sql/incident-target.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` |
| 3 | `Read deployment` | HTTP Request | GET `{{ 'https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/' + encodeURIComponent($json.namespace) + '/deployments/' + encodeURIComponent(String($json.workload).split('/')[1]) }}`, credential `k8s-diagnose`, Include Response Headers and Status on, Never Error on, Timeout 8000, Retry On Fail on (2) |
| 4 | `Read replicasets` | HTTP Request | GET `{{ 'https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/' + encodeURIComponent($('Load target').item.json.namespace) + '/replicasets' }}`, same settings as 3. Connect 3 to 4 |
| 5 | `Plan rollback` | Code, Run Once for All Items | paste `workflows/code/24-remediate-rollback-plan.js` |
| 6 | `Request action` | Postgres | `workflows/sql/action-request.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id, 'rollback', $('Plan rollback').item.json.params_json, $('Execute Workflow Trigger').item.json.requested_by ?? 'policy', $('Execute Workflow Trigger').item.json.approval_id ?? ''] }}` |
| 7 | `Build rollback request` | Code | paste `workflows/code/25-remediate-rollback-request.js` |
| 8 | `Skipped?` | IF | `{{ $json.skip }}` is true: to `Return skipped` |
| 9 | `Dry run?` | IF | `{{ $json.dry_run }}` is true: to `Finish dry run` |
| 10 | `Rollback` | HTTP Request | false branch of 9. PATCH `{{ $json.patch_url }}`, credential **`k8s-remediate`**, header `Content-Type` = `application/json-patch+json`, Send Body on, Body Content Type Raw, Content Type `application/json-patch+json`, Body `{{ $json.patch_body_json }}`, Never Error on, Include Response Headers and Status on, Timeout 8000, **Retry On Fail off** |
| 11 | `Evaluate patch` | Code | paste `workflows/code/26-remediate-rollback-result.js` |
| 12 | `Finish action` | Postgres | `workflows/sql/action-finish.sql`, Query Parameters `{{ [$json.action_id, $json.outcome, $json.result_json] }}` |
| 13 | `Succeeded?` | IF | `{{ $('Evaluate patch').item.json.outcome }}` equals `succeeded`: true to `Verify`, false to `Return failed` |
| 14 | `Verify` | Execute Workflow | `09 verify`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').item.json.incident_id) }}`, `action_id` = `{{ Number($('Evaluate patch').item.json.action_id) }}` |
| 15 | `Finish dry run` | Postgres | `action-finish.sql`, Query Parameters `{{ [$('Build rollback request').item.json.action_id, 'succeeded', JSON.stringify({ dry_run: true, would_patch: $('Build rollback request').item.json.patch_url, from_revision: $('Build rollback request').item.json.from_revision, to_revision: $('Build rollback request').item.json.to_revision, target_images: $('Build rollback request').item.json.target_images })] }}`, then `Return dry run` |
| 16 | `Return skipped`, `Return dry run`, `Return failed`, `Return` | Code | as in `08 remediate-scale` |
Error workflow `10 error-handler`, publish.

## 4. Router `16 remediate`
Add a third output to `Which action?`: rule `rollback`, then a new Execute Workflow node `Run rollback` (workflow `08 remediate-rollback`, wait on, same three fields as `Run scale`). The fallback output stays last.

## 5. Test (dry run first)
```
kubectl --context kind-kube-resolve -n workloads set image deploy/chaos-app chaos-app=kube-resolve/chaos-app:does-not-exist
```
(With one replica the old pod keeps serving, so the service stays up; the new pod sits in ImagePullBackOff.)
Expect: about 2 to 3 minutes later an `ImagePullBackOff` incident, policy `needs_approval` for `rollback`, Approve in Slack, then a dry-run action with `would_patch` ending in `/deployments/chaos-app`, `from_revision` N and `to_revision` N-1.
Real run: set `dry_run: enabled: false`, seed, repeat. Then `kubectl --context kind-kube-resolve -n workloads get deploy chaos-app -o jsonpath='{.spec.template.spec.containers[0].image}'` shows the old image again, and the incident ends `resolved` (check `rollback_applied: true`).
Put the dry run back (`dry_run` true, seed) and check the image is the good one before the next scenario.
To see a refusal: wait until the bad revision is older than 60 minutes and retry: the action row says `rollout_too_old`.

## First-run checks (report the first that behaves differently)
- `Read replicasets` returns 200 and a body with `items` (403 means `k8s-diagnose` cannot list ReplicaSets in that namespace).
- The PATCH answers 200 (415: the content type must be exactly `application/json-patch+json`; 422: the template was rejected: send me the `message`).
- In `actions.params` the revisions look right (`from_revision` is the Deployment's current `deployment.kubernetes.io/revision`).
