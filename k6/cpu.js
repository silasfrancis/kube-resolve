// k6 scenario: cpu. Steady /work traffic on chaos-app-cpu until KRHighCPU fires (and, after a scale, until it clears).
// How the numbers work (measured on the first run: one request a second at 300 ms never raised CPU above about 30%):
// /work loops until a WALL-CLOCK deadline, and the pod's CPU limit is 250m, so while a request is running the pod gets at most
// 250 ms of CPU per second. The pod therefore uses about 250m times the share of time that some request is running, not
// RATE x WORK_MS. Share of time busy = RATE x WORK_MS (capped at 1). The alert needs the pod above 80% (200m) for 3 minutes.
//   RATE 4 x 300 ms = 1.2, so a request is always running: one pod is pinned at its limit (100%) and the alert fires.
//   After a scale to 2 the Service splits the traffic: 2 x 300 ms = 0.6 busy, so each pod is at about 60% and the alert clears.
// If it never fires, raise RATE; if it does not clear after the scale, lower it.
// Connections: kube-proxy spreads load per CONNECTION, not per request. With keep-alive, k6 keeps sending over the connections it opened
// to the first pod, so a new replica would get nothing and the alert would never clear. noConnectionReuse makes every request a new
// connection, so the Service splits the traffic across the replicas, as real clients do.
// DURATION: the alert needs about 5 minutes to fire, then the approval, the scale and about 3 minutes for the alert to clear. The
// load has to last until the incident is resolved: if k6 stops first, the CPU falls on its own and the alert clears without the scale.
// Settings: edit here, then run: bash k6/manifests.sh (rebuilds k8s/k6/cpu.yaml)
import http from 'k6/http';
import { check } from 'k6';

const TARGET = 'http://chaos-app-cpu.workloads.svc:8080';
const RATE = 4;
const DURATION = '15m';   // stop earlier with: task k6:stop
const WORK_MS = 300;

export const options = {
  scenarios: { cpu: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  noConnectionReuse: true,
  thresholds: { http_req_failed: ['rate<0.01'] },
};

export default function () {
  check(http.get(`${TARGET}/work?ms=${WORK_MS}`, { timeout: '30s' }), { 'answers 200': (x) => x.status === 200 });
}
