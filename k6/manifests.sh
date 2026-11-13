#!/usr/bin/env bash
# Rebuilds k8s/k6/<scenario>.yaml (a ConfigMap holding the script, then the Job that runs it) from k6/<scenario>.js.
# Edit the .js files, run this, then apply the manifest. Linux, run from anywhere:  bash k6/manifests.sh
set -euo pipefail

IMAGE="grafana/k6:2.2.0"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$root/k8s/k6"
mkdir -p "$out"

for js in "$root"/k6/*.js; do
  name="$(basename "$js" .js)"
  {
    cat <<EOF
# k6 scenario "${name}": the script (ConfigMap) and the Job that runs it. GENERATED from k6/${name}.js by k6/manifests.sh: edit the .js, not this file.
# Start:   kubectl --context kind-kube-resolve apply -f k8s/k6/${name}.yaml
# Logs:    kubectl --context kind-kube-resolve -n k6 logs -f job/k6-${name}
# Stop:    kubectl --context kind-kube-resolve delete -f k8s/k6/${name}.yaml
# Again:   a finished Job is not started by a second apply, so delete it first, then apply.
apiVersion: v1
kind: ConfigMap
metadata:
  name: k6-${name}
  namespace: k6
  labels:
    app.kubernetes.io/name: k6-${name}
    app.kubernetes.io/part-of: kube-resolve
data:
  ${name}.js: |
EOF
    sed 's/^/    /' "$js"
    cat <<EOF
---
apiVersion: batch/v1
kind: Job
metadata:
  name: k6-${name}
  namespace: k6
  labels:
    app.kubernetes.io/name: k6-${name}
    app.kubernetes.io/part-of: kube-resolve
spec:
  backoffLimit: 0                    # a failed threshold is a result, not something to retry
  template:
    metadata:
      labels:
        app.kubernetes.io/name: k6-${name}
        app.kubernetes.io/part-of: kube-resolve
    spec:
      restartPolicy: Never
      securityContext:
        runAsNonRoot: true
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: k6
          image: ${IMAGE}
          imagePullPolicy: IfNotPresent
          args: ["run", "/scripts/${name}.js"]
          volumeMounts:
            - name: script
              mountPath: /scripts
              readOnly: true
          resources:                 # one run at a time, on a small VM
            requests:
              cpu: 100m
              memory: 128Mi
            limits:
              cpu: 500m
              memory: 256Mi
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
      volumes:
        - name: script
          configMap:
            name: k6-${name}
EOF
  } > "$out/$name.yaml"
  echo "wrote k8s/k6/$name.yaml"
done
