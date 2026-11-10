#!/usr/bin/env bash
# CPU load for the "saturation, then scale" demo. Starts one small pod in the cluster that calls chaos-app's /work
# endpoint (burns CPU for MS milliseconds per request) one request at a time.
#   bash scripts/chaos-cpu.sh start [seconds]     default 900. Runs, then the pod finishes by itself
#   bash scripts/chaos-cpu.sh status              shows the load pod and the CPU use of the chaos-app pods
#   bash scripts/chaos-cpu.sh stop                deletes the load pod
# One worker on purpose: with a single chaos-app pod it keeps that pod at its CPU limit (the KRHighCPU alert after 3 minutes);
# after a scale to 2 pods the same requests are shared, each pod is busy about half the time and the alert should clear.
# More workers keep every pod saturated whatever the replica count, so use WORKERS=1 for the demo.
#   Variables: WORKERS (default 1), MS (default 500), NS (default workloads), TARGET (default chaos-app)
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

KC=(kubectl --context kind-kube-resolve)
NS="${NS:-workloads}"; TARGET="${TARGET:-chaos-app}"; WORKERS="${WORKERS:-1}"; MS="${MS:-500}"
POD="chaos-cpu-load"
[[ $WORKERS =~ ^[1-9][0-9]?$ ]] || die "WORKERS must be a number from 1 to 99"
[[ $MS =~ ^[0-9]{1,4}$ && $MS -ge 1 && $MS -le 10000 ]] || die "MS must be 1 to 10000 (the endpoint limit)"
[[ $TARGET =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ && $NS =~ ^[a-z0-9]([-a-z0-9]*[a-z0-9])?$ ]] || die "NS and TARGET must be Kubernetes names"

cmd="${1:-}"
case "$cmd" in
  start)
    secs="${2:-900}"
    [[ $secs =~ ^[0-9]{1,5}$ && $secs -ge 10 ]] || die "seconds must be a number of 10 or more"
    "${KC[@]}" -n "$NS" delete pod "$POD" --ignore-not-found --wait=true > /dev/null
    url="http://${TARGET}.${NS}.svc:8080/work?ms=${MS}"
    loop="end=\$(( \$(date +%s) + ${secs} )); while [ \$(date +%s) -lt \$end ]; do wget -q -T 5 -O /dev/null '${url}' || sleep 1; done"
    script=""; for _ in $(seq "$WORKERS"); do script+="( ${loop} ) & "; done; script+="wait"
    log "starting $WORKERS worker(s) against $url for ${secs}s"
    # The security settings match the restricted profile, so the pod is accepted whatever the namespace enforces.
    "${KC[@]}" -n "$NS" run "$POD" --restart=Never --image=busybox:1.36 --labels="app.kubernetes.io/name=chaos-load" \
      --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"chaos-cpu-load","image":"busybox:1.36","command":["sh","-c",'"$(printf '%s' "$script" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')"'],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}},"resources":{"requests":{"cpu":"10m","memory":"8Mi"},"limits":{"cpu":"100m","memory":"32Mi"}}}]}}'
    log "load is running. Watch with: bash scripts/chaos-cpu.sh status"
    ;;
  status)
    "${KC[@]}" -n "$NS" get pod "$POD" 2>&1 || true
    "${KC[@]}" -n "$NS" get deploy "$TARGET" 2>&1 || true
    "${KC[@]}" -n "$NS" top pod -l "app.kubernetes.io/name=$TARGET" 2>&1 || echo "(kubectl top needs metrics-server; the Prometheus graph for container_cpu_usage_seconds_total works without it)"
    ;;
  stop)
    "${KC[@]}" -n "$NS" delete pod "$POD" --ignore-not-found
    ;;
  *) die "usage: bash scripts/chaos-cpu.sh start [seconds] | status | stop" ;;
esac
