// k6 scenario: fulldisk. POST /fill on chaos-app-fulldisk until the 100Mi limit of the emptyDir is passed; the kubelet then evicts the pod.
// The files are left in place on purpose: deleting them would bring the volume back under its limit before the eviction.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/fulldisk.yaml.
import http from 'k6/http';
import { check, sleep } from 'k6';

const TARGET = 'http://chaos-app-fulldisk.workloads.svc:8080';
const STEP_MB = 50;
const FILLS = 3;     // 3 x 50 MB passes the 100Mi limit
const PAUSE_S = 5;

export const options = {
  scenarios: { fulldisk: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '3m' } },
  thresholds: { checks: ['rate==1'] },
};

export default function () {
  let accepted = 0;
  for (let i = 0; i < FILLS; i++) {
    const res = http.post(`${TARGET}/fill?mb=${STEP_MB}`, null, { timeout: '30s' });
    console.log(`fill ${i + 1} of ${FILLS}: status ${res.status} ${String(res.body).slice(0, 120)}`);
    if (res.status !== 200) break;
    accepted++;
    sleep(PAUSE_S);
  }
  check(accepted, { 'the first fill was accepted': (n) => n >= 1 });
}
