// k6 scenario: rollout (bad rollout under load). Steady traffic on chaos-app while chaos-app-bad-rollout.yaml is applied by hand.
// The faulty pods never become Ready, so users must see no errors and no answer may come from the faulty build.
// Order: apply this Job, wait a minute, apply k8s/manifests/workloads/chaos-app-bad-rollout.yaml, approve the rollback in Slack.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/rollout.yaml.
import http from 'k6/http';
import { check } from 'k6';
import { Rate } from 'k6/metrics';

const TARGET = 'http://chaos-app.workloads.svc:8080';
const RATE = 5;
const DURATION = '8m';

const servedByFaulty = new Rate('served_by_faulty');

export const options = {
  scenarios: { rollout: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 20, maxVUs: 100 } },
  thresholds: { http_req_failed: ['rate<0.01'], served_by_faulty: ['rate==0'] },
};

const body = (res) => { try { return JSON.parse(res.body); } catch (e) { return {}; } };

export default function () {
  const res = http.get(`${TARGET}/`, { timeout: '5s' });
  check(res, { 'answers 200': (x) => x.status === 200 });
  servedByFaulty.add(body(res).faulty === true);
}
