// Code node "Build record"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Input : every alert after owner resolution (merged).
// Output: ONE item per fingerprint input. Several pods of one workload become one record with a pods list;
//         if any alert for that workload is still firing the record is 'firing', so a pod that cleared
//         while another one still fails never resolves the incident.
// The Crypto node after this one hashes fingerprint_input (SHA256, hex) into "fingerprint".
const REOPEN_WINDOW_MINUTES = $('Settings').first().json.data.incident.reopen_window_minutes;   // workflow 17 settings
const RANK = { critical: 3, warning: 2, info: 1 };

const groups = new Map();
for (const { json: a } of $input.all()) {
  const key = [a.cluster, a.namespace, a.workload, a.alert_type].join('|');
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(a);
}

const out = [];
for (const [key, alerts] of groups) {
  const firing = alerts.filter((a) => a.status === 'firing');
  const lead = (firing.length ? firing : alerts)[0];
  const severity = alerts.map((a) => a.severity).sort((x, y) => RANK[y] - RANK[x])[0];
  out.push({
    json: {
      fingerprint_input: key,
      status: firing.length ? 'firing' : 'resolved',
      cluster: lead.cluster,
      namespace: lead.namespace,
      workload: lead.workload,
      alert_type: lead.alert_type,
      severity,
      source: lead.source,
      group_key: lead.group_key,
      summary: lead.summary,
      starts_at: lead.starts_at,
      pods: [...new Set(alerts.map((a) => a.pod).filter(Boolean))],
      labels: lead.labels,
      workload_resolved: alerts.every((a) => a.workload_resolved),
      reopen_window_minutes: REOPEN_WINDOW_MINUTES,
    },
  });
}
return out;
