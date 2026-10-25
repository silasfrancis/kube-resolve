// Code node "Owner step 1"  |  Mode: Run Once for Each Item  |  Language: JavaScript
// Sits after the HTTP Request "GET pod" (Options: Never Error ON, Include Response Headers and Status ON;
// Settings: On Error = Continue (regular output)).
// Reads the alert from "Validate and split" and the pod response from the previous node.
// Output: the alert plus workload, needs_rs and rs_name.
const base = $('Validate and split').item.json;
const resp = $input.item.json;

// Fallback when the pod no longer exists (deleted, replaced, or already restarted by us).
function guessFromPodName(pod) {
  let m = pod.match(/^(.+)-[a-z0-9]{8,10}-[a-z0-9]{5}$/);   // <deployment>-<replicaset hash>-<pod suffix>
  if (m) return 'deployment/' + m[1];
  m = pod.match(/^(.+)-\d+$/);                                // <statefulset>-<ordinal>
  if (m) return 'statefulset/' + m[1];
  return 'pod/' + pod;
}

if (resp.statusCode === 200 && resp.body && resp.body.metadata) {
  const owners = resp.body.metadata.ownerReferences || [];
  const owner = owners.find((o) => o.controller) || owners[0];
  if (!owner) {
    return { json: { ...base, workload: 'pod/' + base.pod, workload_resolved: true, needs_rs: false, rs_name: null } };
  }
  if (owner.kind === 'ReplicaSet') {
    return { json: { ...base, workload: null, workload_resolved: false, needs_rs: true, rs_name: owner.name } };
  }
  return { json: { ...base, workload: owner.kind.toLowerCase() + '/' + owner.name, workload_resolved: true,
                   needs_rs: false, rs_name: null } };
}

// 404, timeout or any failure: guess from the name and say so (it is recorded with the incident)
return { json: { ...base, workload: guessFromPodName(base.pod), workload_resolved: false, needs_rs: false, rs_name: null } };
