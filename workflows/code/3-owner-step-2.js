// Code node "Owner step 2"  |  Mode: Run Once for Each Item  |  Language: JavaScript
// Sits after the HTTP Request "GET ReplicaSet" (same options as "GET pod").
// Output: the same item with workload filled in.
const base = $('Owner step 1').item.json;
const resp = $input.item.json;

if (resp.statusCode === 200 && resp.body && resp.body.metadata) {
  const owners = resp.body.metadata.ownerReferences || [];
  const owner = owners.find((o) => o.controller) || owners[0];
  if (owner && owner.kind === 'Deployment') {
    return { json: { ...base, workload: 'deployment/' + owner.name, workload_resolved: true } };
  }
  return { json: { ...base, workload: 'replicaset/' + base.rs_name, workload_resolved: true } };
}

// ReplicaSet gone: strip the trailing hash from its name
const m = base.rs_name.match(/^(.+)-[a-z0-9]{8,10}$/);
return { json: { ...base, workload: m ? 'deployment/' + m[1] : 'replicaset/' + base.rs_name, workload_resolved: false } };
