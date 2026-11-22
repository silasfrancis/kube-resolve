# Where to change what

One place per kind of value. If a value is not here, it is a fixed limit in a snippet (last table).

## 1. `17 settings` (workflow, node `Values`): addresses and diagnosis tuning
Change it in n8n, nothing else needs pasting. See `workflows/specs/09a-settings.md`.

| Group | Values |
|---|---|
| `cluster`, `prometheus`, `loki` | Kubernetes API, Prometheus and Loki addresses; cluster name (part of every fingerprint, change with care) |
| `incident` | `reopen_window_minutes` |
| `slack`, `urls` | alerts channel, Grafana and Prometheus public URLs, thread rotation |
| `diagnosis` | `lookback_minutes`, `recent_rollout_minutes`, `cpu_near_limit_ratio` (0.8), `memory_near_limit_ratio` (0.9), `max_pods`, `log_tail_lines`, `max_log_lines`, `max_log_bytes`, `max_events` |

## 2. `policies/kube-resolve/policy.yaml`: what may be done
Edit the file, then `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`. These values live here, not in n8n, because the database guards (`action-request.sql`, `approval-request.sql`) read them from the database and cannot reach the n8n settings workflow.

| Heading | Values |
|---|---|
| `dry_run`, `kill_switch`, `allowed_workloads` | whether actions really run, the stop switch, which workloads may be touched |
| `actions.<name>` | `mode` (auto, approval, notify_only), `cooldown_minutes`, `max_attempts`, `blocked_categories`; scale: `min_replicas`, `max_replicas`, `step`; rollback: `max_change_age_minutes` (60) |
| `category_actions` | which action each cause gets |
| `verify` | `deadline_minutes`, `poll_seconds`, `stable_minutes` |
| `approvals` | `expiry_minutes`, `approvers` |
| `escalation` | `stale_minutes` |
| `ai` | `enabled`, `mode`, `model`, `min_confidence`, call limits |

## 3. Prometheus and Alertmanager: when an alert fires
`k8s/manifests/monitoring/alert-rules.yaml`: the `for:` time and the threshold of each alert (for example `KRDeploymentUnavailable` 3m, `KRHighCPU` above 0.8 for 3m). `k8s/helm/kube-prometheus-stack.values.yaml`: grouping times and the inhibit rule. Apply with your monitoring task.

## 4. Secrets
n8n credentials and `compose/secrets/`, never in settings or policy.

## 5. Fixed limits that stay in the snippets
Safety caps that are not worth a knob: the stored size of one evidence item (`MAX_PAYLOAD_CHARS` 16000, `7-diagnose-evidence.js`), the AI validator's text limits (`18-ai-validate.js`), the minimum evidence size for the AI (`17-ai-build-prompt.js`), the age limit of a Slack signature (300 s, `13-slack-verify-prepare.js`), and the PromQL rate windows in `6-diagnose-plan.js`.
