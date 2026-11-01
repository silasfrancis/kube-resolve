#!/usr/bin/env python3
"""Validate policies/policy.yaml and turn it into SQL for the policy_config table.

  python3 scripts/policy.py validate [file]      exit 0 if valid, 1 with the list of problems
  python3 scripts/policy.py sql [file]           validate, then print the upsert SQL

Needs PyYAML (Debian/Ubuntu: apt install python3-yaml; scripts/install-tools.sh does it).
"""
import json
import re
import sys

try:
    import yaml
except ImportError:
    sys.exit("PyYAML is missing: sudo apt-get install -y python3-yaml")

ACTIONS = {"restart", "scale", "rollback", "diagnostic_job"}
MODES = {"auto", "approval", "notify_only"}
CATEGORIES = {"app_error", "config", "scheduling", "storage", "resource", "deployment", "unknown"}
ALERT_TYPES = {"CrashLoopBackOff", "ImagePullBackOff", "OOMKilled", "PodPending",
               "DeploymentUnavailable", "PVCPending", "NodeNotReady", "NodePressure"}
KEYS = {"dry_run", "kill_switch", "allowed_workloads", "actions", "alert_actions", "verify", "approvals", "never_automate"}
NAME = re.compile(r"^[a-z0-9]([-a-z0-9]*[a-z0-9])?$")


def is_int(v, minimum):
    return isinstance(v, int) and not isinstance(v, bool) and v >= minimum


def problems(doc):
    p = []
    if not isinstance(doc, dict):
        return ["the file must be a mapping of keys to values"]
    for k in sorted(set(doc) - KEYS):
        p.append(f"unknown top-level key: {k}")
    for k in sorted(KEYS - set(doc)):
        p.append(f"missing top-level key: {k}")

    for k in ("dry_run", "kill_switch"):
        v = doc.get(k)
        if k in doc and not (isinstance(v, dict) and isinstance(v.get("enabled"), bool)):
            p.append(f"{k}.enabled must be true or false")
    ks = doc.get("kill_switch")
    if isinstance(ks, dict) and "reason" in ks and not isinstance(ks["reason"], str):
        p.append("kill_switch.reason must be a string")

    aw = doc.get("allowed_workloads")
    if "allowed_workloads" in doc:
        if not isinstance(aw, list):
            p.append("allowed_workloads must be a list")
        else:
            for n, w in enumerate(aw):
                where = f"allowed_workloads[{n}]"
                if not isinstance(w, dict) or set(w) != {"cluster", "namespace", "workload"}:
                    p.append(f"{where} needs exactly cluster, namespace and workload")
                    continue
                if not all(isinstance(w[x], str) and w[x] for x in w):
                    p.append(f"{where} values must be non-empty strings")
                    continue
                if not NAME.match(w["namespace"]):
                    p.append(f"{where}.namespace is not a valid name: {w['namespace']}")
                kind, _, name = w["workload"].partition("/")
                if kind != "deployment" or not NAME.match(name):
                    p.append(f"{where}.workload must be deployment/<name> (stateless Deployments only), got {w['workload']}")

    acts = doc.get("actions")
    if "actions" in doc:
        if not isinstance(acts, dict):
            p.append("actions must be a mapping")
        else:
            for name, a in acts.items():
                where = f"actions.{name}"
                if name not in ACTIONS:
                    p.append(f"{where}: only {sorted(ACTIONS)} can ever be automated")
                    continue
                if not isinstance(a, dict):
                    p.append(f"{where} must be a mapping")
                    continue
                if not isinstance(a.get("enabled"), bool):
                    p.append(f"{where}.enabled must be true or false")
                if a.get("mode") not in MODES:
                    p.append(f"{where}.mode must be one of {sorted(MODES)}")
                if not is_int(a.get("cooldown_minutes"), 0):
                    p.append(f"{where}.cooldown_minutes must be a whole number >= 0")
                if not is_int(a.get("max_attempts"), 1):
                    p.append(f"{where}.max_attempts must be a whole number >= 1")
                bc = a.get("blocked_categories", [])
                if not isinstance(bc, list) or not set(bc) <= CATEGORIES:
                    p.append(f"{where}.blocked_categories must be a list of {sorted(CATEGORIES)}")

    aa = doc.get("alert_actions")
    if "alert_actions" in doc:
        if not isinstance(aa, dict):
            p.append("alert_actions must be a mapping")
        else:
            for t, a in aa.items():
                if t not in ALERT_TYPES:
                    p.append(f"alert_actions.{t}: unknown alert type")
                if a != "none" and a not in ACTIONS:
                    p.append(f"alert_actions.{t} must be none or one of {sorted(ACTIONS)}")
                elif a != "none" and isinstance(acts, dict) and a not in acts:
                    p.append(f"alert_actions.{t} proposes {a}, which is not defined under actions")

    v = doc.get("verify")
    if "verify" in doc and not (isinstance(v, dict) and is_int(v.get("deadline_minutes"), 1) and is_int(v.get("poll_seconds"), 5)):
        p.append("verify needs deadline_minutes (>= 1) and poll_seconds (>= 5), whole numbers")
    ap = doc.get("approvals")
    if "approvals" in doc and not (isinstance(ap, dict) and is_int(ap.get("expiry_minutes"), 1) and isinstance(ap.get("approvers"), list)):
        p.append("approvals needs expiry_minutes (>= 1) and approvers (a list)")
    na = doc.get("never_automate")
    if "never_automate" in doc and not (isinstance(na, list) and all(isinstance(x, str) for x in na)):
        p.append("never_automate must be a list of strings")
    return p


def lit(s):
    return "'" + s.replace("'", "''") + "'"


def to_sql(doc):
    out = ["-- generated by scripts/policy.py from policies/policy.yaml", "BEGIN;"]
    for k in sorted(doc):
        v = lit(json.dumps(doc[k], sort_keys=True))
        if k == "kill_switch":
            # never overwrite a switch an operator has turned on
            out.append(f"INSERT INTO policy_config (key, value) VALUES ({lit(k)}, {v}::jsonb) ON CONFLICT (key) DO NOTHING;")
        else:
            out.append(f"INSERT INTO policy_config (key, value) VALUES ({lit(k)}, {v}::jsonb) "
                       f"ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;")
    out.append("COMMIT;")
    return "\n".join(out) + "\n"


def main(argv):
    if len(argv) < 2 or argv[1] not in ("validate", "sql"):
        sys.exit(__doc__)
    path = argv[2] if len(argv) > 2 else "policies/policy.yaml"
    try:
        with open(path) as f:
            doc = yaml.safe_load(f)
    except (OSError, yaml.YAMLError) as e:
        sys.exit(f"cannot read {path}: {e}")
    found = problems(doc)
    if found:
        print(f"{path} is not valid:", file=sys.stderr)
        for x in found:
            print("  - " + x, file=sys.stderr)
        return 1
    if argv[1] == "sql":
        sys.stdout.write(to_sql(doc))
    else:
        print(f"{path} is valid")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
