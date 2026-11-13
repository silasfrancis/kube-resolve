// k6 scenario: steady (positive load). A steady mix of /, /work and /slow on chaos-app; no failed request allowed.
// Run it once on a healthy cluster as the baseline, read p(95) in the log, then set P95_MS a little above it.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/steady.yaml.
import http from 'k6/http';
import { check } from 'k6';

const TARGET = 'http://chaos-app.workloads.svc:8080';
const RATE = 5;          // requests per second
const DURATION = '1m';
const P95_MS = 0;        // 0 = no latency limit yet

export const options = {
  scenarios: { steady: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  thresholds: Object.assign({ http_req_failed: ['rate==0'] }, P95_MS ? { http_req_duration: [`p(95)<${P95_MS}`] } : {}),
};

export default function () {
  const pick = Math.random();
  const path = pick < 0.4 ? '/' : pick < 0.7 ? '/work?ms=20' : '/slow?ms=50';
  check(http.get(`${TARGET}${path}`, { timeout: '10s' }), { 'answers 200': (x) => x.status === 200 });
}
