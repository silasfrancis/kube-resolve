// k6 scenario: cpu. Steady /work traffic on chaos-app-cpu until KRHighCPU fires (and, after a scale, until it clears).
// Starting point from the numbers, not a measurement: the limit is 250m and the alert is above 80% (200m). One request a second
// burning 300 ms is 0.3 CPU of demand: one pod is held at its limit (alert fires); after a scale to 2 each pod carries 0.15 CPU
// (60%) and the alert clears. If it never fires, raise WORK_MS; if it does not clear after the scale, lower it.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/cpu.yaml.
import http from 'k6/http';
import { check } from 'k6';

const TARGET = 'http://chaos-app-cpu.workloads.svc:8080';
const RATE = 1;
const DURATION = '10m';
const WORK_MS = 300;

export const options = {
  scenarios: { cpu: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  thresholds: { http_req_failed: ['rate<0.01'] },
};

export default function () {
  check(http.get(`${TARGET}/work?ms=${WORK_MS}`, { timeout: '30s' }), { 'answers 200': (x) => x.status === 200 });
}
