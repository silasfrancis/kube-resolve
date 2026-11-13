// k6 scenario: oom. /leak in steps on chaos-app-oom until the container is OOMKilled (limit 64Mi): a request fails before the cap.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/oom.yaml.
import http from 'k6/http';
import { check, sleep } from 'k6';

const TARGET = 'http://chaos-app-oom.workloads.svc:8080';
const STEP_MB = 10;
const MAX_STEPS = 40;
const PAUSE_S = 2;

export const options = {
  scenarios: { oom: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' } },
  thresholds: { checks: ['rate==1'] },
};

export default function () {
  let leaked = 0;
  let killed = false;
  for (let i = 0; i < MAX_STEPS; i++) {
    const res = http.get(`${TARGET}/leak?mb=${STEP_MB}`, { timeout: '5s' });
    if (res.status !== 200) {
      killed = true;
      console.log(`the request failed after ${leaked} MB leaked (status ${res.status}): the container was probably OOMKilled`);
      break;
    }
    leaked += STEP_MB;
    sleep(PAUSE_S);
  }
  check(killed, { 'the container was killed before the leak cap': (k) => k === true });
}
