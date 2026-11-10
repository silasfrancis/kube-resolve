#!/usr/bin/env bash
# Tests whether the NetworkPolicies in k8s/manifests/networkpolicies/ are really ENFORCED by this cluster, using short-lived
# busybox pods that try to reach chaos-app on port 8080. Read-only apart from those pods (they delete themselves).
#   bash scripts/netpol-check.sh
# Exit code: 0 enforced and nothing needed is blocked, 3 not enforced (the policies exist but the network plugin ignores them),
#            1 something that should be allowed is blocked, or chaos-app is not running.
# kind's default network plugin may not enforce NetworkPolicy; in that case install one that does (for example Calico or Cilium) or
# treat these manifests as documentation. This script tells you which case you are in, so you do not claim protection you do not have.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
KC=(kubectl --context kind-kube-resolve)
NS="${NS:-workloads}"; TARGET="${TARGET:-chaos-app}"
URL="http://${TARGET}.${NS}.svc:8080/healthz"

"${KC[@]}" -n "$NS" get deploy "$TARGET" > /dev/null 2>&1 || die "deployment $NS/$TARGET not found. Apply k8s/manifests/workloads/chaos-app.yaml first"
"${KC[@]}" -n "$NS" get networkpolicy default-deny-ingress > /dev/null 2>&1 || die "the policies are not applied. Run: kubectl --context kind-kube-resolve apply -f k8s/manifests/networkpolicies/"

# probe <namespace> <labels>: succeeds (exit 0) when the request reached chaos-app
probe() {
  local ns="$1" labels="$2" name="np-probe-$RANDOM"
  "${KC[@]}" -n "$ns" run "$name" --rm -i --quiet --restart=Never --image=busybox:1.36 --labels="$labels" \
    --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":65534,"seccompProfile":{"type":"RuntimeDefault"}},"containers":[{"name":"'"$name"'","image":"busybox:1.36","command":["wget","-q","-T","4","-O","/dev/null","'"$URL"'"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}}}]}}' \
    > /dev/null 2>&1
}

fail=0; leaks=0
expect_allowed() { if probe "$2" "$3"; then printf '  %-52s reached (allowed, as intended)\n' "$1"; else printf '  %-52s BLOCKED (should be allowed)\n' "$1"; fail=1; fi; }
expect_denied()  { if probe "$2" "$3"; then printf '  %-52s reached (NOT blocked)\n' "$1"; leaks=$((leaks + 1)); else printf '  %-52s blocked (as intended)\n' "$1"; fi; }

log "probing $URL"
expect_allowed "pod in the monitoring namespace (Prometheus path)" monitoring "app.kubernetes.io/name=np-probe"
expect_allowed "load pod in $NS (label chaos-load)"                 "$NS"      "app.kubernetes.io/name=chaos-load"
expect_denied  "pod in the default namespace"                       default    "app.kubernetes.io/name=np-probe"
expect_denied  "unlabelled pod in $NS"                              "$NS"      "app.kubernetes.io/name=np-probe"

if ((fail)); then die "a request that should be allowed was blocked: the policy is too tight or chaos-app is not ready"; fi
if ((leaks > 0)); then
  log "NOT ENFORCED: $leaks request(s) that the policies deny still got through."
  echo "The network plugin of this cluster ignores NetworkPolicy. The manifests are correct but protect nothing here." >&2
  exit 3
fi
log "ENFORCED: the policies block what they should and allow what is needed."
