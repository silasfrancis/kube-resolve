// k6 scenario: smoke (positive checks). One pass over the read endpoints of chaos-app, a /config round trip, and two bad inputs.
// Settings: edit here, then run `bash k6/manifests.sh` to rebuild k8s/k6/smoke.yaml.
import http from 'k6/http';
import { check } from 'k6';

const TARGET = 'http://chaos-app.workloads.svc:8080';

export const options = {
  scenarios: { smoke: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '1m' } },
  thresholds: { checks: ['rate==1'] },   // every check must pass
};

const body = (res) => { try { return JSON.parse(res.body); } catch (e) { return {}; } };

export default function () {
  const get = (p) => http.get(`${TARGET}${p}`, { timeout: '5s' });
  check(get('/'), { '/ answers 200': (x) => x.status === 200, '/ reports the good build (faulty=false)': (x) => body(x).faulty === false });
  check(get('/livez'), { '/livez answers 200': (x) => x.status === 200 });
  check(get('/healthz'), { '/healthz answers 200': (x) => x.status === 200 });
  check(get('/metrics'), { '/metrics answers 200': (x) => x.status === 200, '/metrics has chaosapp_ metrics': (x) => String(x.body).indexOf('chaosapp_') !== -1 });

  const cfg = get('/config');
  const c = body(cfg);
  check(cfg, { 'GET /config answers 200 with error_rate and slow_ms': (x) => x.status === 200 && c.error_rate !== undefined && c.slow_ms !== undefined });
  // set the same values back: a round trip that changes nothing
  const back = http.post(`${TARGET}/config?error_rate=${c.error_rate}&slow_ms=${c.slow_ms}`, null, { timeout: '5s' });
  check(back, { 'POST /config answers 200 with the same values': (x) => x.status === 200 && body(x).error_rate === c.error_rate && body(x).slow_ms === c.slow_ms });
  check(http.post(`${TARGET}/config?error_rate=2`, null, { timeout: '5s' }), { 'error_rate=2 is refused with 400': (x) => x.status === 400 });
  check(http.post(`${TARGET}/config?slow_ms=70000`, null, { timeout: '5s' }), { 'slow_ms=70000 is refused with 400': (x) => x.status === 400 });
}
