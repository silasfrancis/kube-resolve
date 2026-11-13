// k6 scenario: errors. /error?rate=0.3 on chaos-app: between 20% and 40% of the answers must be 500.
// (The rate is sent with each request, so the app's own config is never changed.)
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/errors.yaml.
import http from 'k6/http';
import { Rate } from 'k6/metrics';

const TARGET = 'http://chaos-app.workloads.svc:8080';
const RATE = 5;
const DURATION = '1m';
const ERROR_RATE = 0.3;
const LOW = 0.2;
const HIGH = 0.4;

const injected5xx = new Rate('injected_5xx');

export const options = {
  scenarios: { errors: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  thresholds: { injected_5xx: [`rate>${LOW}`, `rate<${HIGH}`] },
};

export default function () {
  const res = http.get(`${TARGET}/error?rate=${ERROR_RATE}`, { timeout: '10s', responseCallback: http.expectedStatuses(200, 500) });
  injected5xx.add(res.status === 500);
}
