// k6 scenario: crash. /crash on chaos-app-crash, wait until /healthz answers again, crash it again, until CrashLoopBackOff.
// The kubelet waits longer between restarts each time (10 s up to 5 minutes), so a run can take 20 minutes or more, and
// KRPodCrashLooping needs the CrashLoopBackOff state for 2 minutes. Watch: kubectl -n workloads get pods -w
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/crash.yaml.
import http from 'k6/http';
import { check, sleep } from 'k6';

const TARGET = 'http://chaos-app-crash.workloads.svc:8080';
const CRASHES = 8;
const RECOVER_S = 360;   // how long to wait for the pod to come back after each crash

export const options = {
  scenarios: { crash: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '40m' } },
  thresholds: { checks: ['rate==1'] },
};

export default function () {
  let crashed = 0;
  for (let i = 0; i < CRASHES; i++) {
    const res = http.get(`${TARGET}/crash`, { timeout: '5s' });
    if (res.status === 200) crashed++;
    console.log(`crash ${i + 1} of ${CRASHES}: status ${res.status}`);
    sleep(1);   // the process exits 100 ms after the answer
    let waited = 0;
    let up = false;
    while (waited < RECOVER_S) {
      if (http.get(`${TARGET}/healthz`, { timeout: '2s' }).status === 200) { up = true; break; }
      sleep(5);
      waited += 5;
    }
    if (!up) { console.log(`the pod did not come back within ${RECOVER_S}s, stopping`); break; }
  }
  check(crashed, { '/crash was accepted at least 3 times': (n) => n >= 3 });
}
