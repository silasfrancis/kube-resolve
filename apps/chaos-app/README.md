# chaos-app

A small Go HTTP service that can be told to misbehave. It is the target for kube-resolve's failure
scenarios and k6 load tests. Standard library only (no dependencies). Logs are JSON on stdout
(`time`, `level`, `msg`, `app`, `version`, plus fields); metrics are on `/metrics`.

## Endpoints

| Path | What it does |
|------|--------------|
| `GET /` | App name, version, whether it is the faulty build |
| `/livez` | Liveness. Always 200 while the process runs |
| `/healthz` | Readiness. 200, or always 503 in the faulty build |
| `/work?ms=200` | Burns one CPU core for that long (max 10000) |
| `/leak?mb=10` | Allocates and keeps memory (max 512 per call). Repeat until OOMKilled |
| `/error?rate=0.5` | Returns 500 for that fraction of calls; without `rate`, uses the configured rate |
| `/slow?ms=500` | Delays the reply; without `ms`, uses the configured `slow_ms` |
| `/crash` | Replies, then exits with code 1 |
| `GET /config`, `POST /config?error_rate=0.3&slow_ms=500` | Read or change `error_rate` and `slow_ms` at runtime (no redeploy, good for k6) |
| `POST /fill?mb=50`, `DELETE /fill` | Write or remove filler files in `DATA_DIR`. Max 200 MB per call, 400 MB total (on kind a PVC is an unlimited host directory) |
| `GET /metrics` | Prometheus metrics |

## Settings (environment variables)

`PORT` (8080), `ERROR_RATE` (0), `SLOW_MS` (1000), `DATA_DIR` (unset), `CRASH_ON_START=true` (exits at
startup, used for CrashLoopBackOff).

## Good and faulty versions

One source, two builds. `--build-arg FAULTY=true` makes `/healthz` fail and logs
`required upstream config missing: UPSTREAM_URL is not set`, so the evidence has a real cause for
Gemini to find. Rolling it out gives unavailable replicas and a failed rollout (`progressDeadlineSeconds: 60`).

- Good: `silasfrancis/chaos-app:1.0.2`
- Faulty: `kube-resolve/chaos-app:1.1.0-faulty`

## Metrics

`chaosapp_http_requests_total{path,code}`, `chaosapp_http_request_duration_seconds` (histogram, by path),
`chaosapp_leaked_bytes`, `chaosapp_config_error_rate`, `chaosapp_config_slow_ms`, `chaosapp_info{version,faulty}`,
`go_goroutines`, `go_memstats_alloc_bytes`. Scraped through the ServiceMonitor in `manifests/chaos-app.yaml`.
