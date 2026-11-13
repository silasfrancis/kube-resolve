// k6 scenario: latency. /slow?ms=800 on chaos-app: no failed request, and p95 must show the injected delay.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/latency.yaml.
import http from 'k6/http';
import { check } from 'k6';

const TARGET = 'http://chaos-app.workloads.svc:8080';
const RATE = 3;
const DURATION = '1m';
const DELAY_MS = 800;
const MARGIN_MS = 1200;   // p95 must stay under DELAY_MS + MARGIN_MS

export const options = {
  scenarios: { latency: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  thresholds: { http_req_failed: ['rate==0'], http_req_duration: [`p(95)>=${DELAY_MS}`, `p(95)<${DELAY_MS + MARGIN_MS}`] },
};

export default function () {
  check(http.get(`${TARGET}/slow?ms=${DELAY_MS}`, { timeout: '15s' }), { 'answers 200': (x) => x.status === 200 });
}
