#!/usr/bin/env python3
"""Validate an application's policy file and turn it into SQL for the policy_config table.

  python3 scripts/policy.py validate [--app APP] [--schema SCHEMA] [FILE]
  python3 scripts/policy.py sql      [--app APP] [--schema SCHEMA] [FILE]

  APP     the application the policy belongs to (default kube-resolve); one policy_config row set per application
  FILE    default policies/<APP>/policy.yaml
  SCHEMA  default policies/<APP>/schema.json (JSON Schema, draft 2020-12)

Nothing in this script is specific to one application: the keys, types and limits live in the schema. A new heading
in a policy file needs a matching entry in that application's schema.json, not a change here. `sql` validates first and
prints nothing for an invalid file. Exit code 0 = ok, 1 = the file is invalid, 2 = usage or schema problem.

Needs python3-yaml and python3-jsonschema (Debian/Ubuntu: apt install python3-yaml python3-jsonschema).

Reading rules (stricter than plain YAML, so a file means the same thing to everyone):
  - true and false are the only booleans (yes, no, on, off stay strings); dates stay strings, not date objects
  - numbers follow the JSON grammar (12:30 is a string, not 750)
  - a key written twice is an error, not "the last one wins"
  - every value must be plain JSON (objects with text keys, lists, text, numbers, true, false, null)

schema extensions read by this script:
  x-seed-keep-existing  list of keys that are only inserted when missing (the kill switch: re-seeding never resets it)
  x-references          [{from, values_in_keys_of, except}] every value of mapping `from` must be a key of mapping
                        `values_in_keys_of` (or listed in `except`)
  x-errors              {keyword: message} readable message when that keyword fails on the subschema holding it
"""
import argparse
import json
import math
import os
import re
import sys

try:
    import yaml
    from jsonschema import Draft202012Validator
    from jsonschema.exceptions import SchemaError
except ImportError as e:
    sys.exit(f"missing Python package ({e.name}): sudo apt-get install -y python3-yaml python3-jsonschema")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_RE = re.compile(r"^[a-z][a-z0-9-]*$")


# --------------------------------------------------------------------------- reading
def _strict_loader():
    class Loader(yaml.SafeLoader):
        pass

    drop = {"tag:yaml.org,2002:bool", "tag:yaml.org,2002:timestamp", "tag:yaml.org,2002:int", "tag:yaml.org,2002:float"}
    Loader.yaml_implicit_resolvers = {
        k: [(t, r) for t, r in v if t not in drop] for k, v in yaml.SafeLoader.yaml_implicit_resolvers.items()}
    Loader.add_implicit_resolver("tag:yaml.org,2002:bool", re.compile(r"^(?:true|false)$"), list("tf"))
    Loader.add_implicit_resolver("tag:yaml.org,2002:int", re.compile(r"^-?(?:0|[1-9][0-9]*)$"), list("-0123456789"))
    Loader.add_implicit_resolver(
        "tag:yaml.org,2002:float",
        re.compile(r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$"), list("-0123456789"))

    def construct_mapping(loader, node, deep=False):
        seen = set()
        for key_node, _ in node.value:
            key = loader.construct_object(key_node, deep=True)
            if isinstance(key, (str, int, float, bool)) and key in seen:
                raise yaml.constructor.ConstructorError(
                    None, None, f"duplicate key {key!r}: it would silently override the first one", key_node.start_mark)
            seen.add(key)
        return yaml.SafeLoader.construct_mapping(loader, node, deep)

    Loader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, construct_mapping)
    return Loader


def load_yaml(path):
    with open(path, encoding="utf-8") as f:
        return yaml.load(f, Loader=_strict_loader())


def json_problems(value, where="<top level>"):
    """Everything that would not survive a round trip through JSON."""
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            if not isinstance(k, str):
                out.append(f"{where}: key {k!r} must be text")
                continue
            out += json_problems(v, f"{where}.{k}" if where != "<top level>" else k)
    elif isinstance(value, list):
        for i, v in enumerate(value):
            out += json_problems(v, f"{where}[{i}]")
    elif isinstance(value, float) and not math.isfinite(value):
        out.append(f"{where}: {value} is not a JSON number")
    elif value is not None and not isinstance(value, (str, int, float, bool)):
        out.append(f"{where}: {type(value).__name__} is not plain JSON")
    return out


# --------------------------------------------------------------------------- checking
def dotted(path):
    out = ""
    for p in path:
        out += f"[{p}]" if isinstance(p, int) else (f".{p}" if out else str(p))
    return out or "<top level>"


def problems(doc, schema):
    """All reasons the document breaks the schema, readable, without duplicates."""
    found = []
    safe = json_problems(doc)
    if safe:
        return safe
    validator = Draft202012Validator(schema)
    for err in sorted(validator.iter_errors(doc), key=lambda e: [str(p) for p in e.absolute_path]):
        custom = (err.schema.get("x-errors") or {}).get(err.validator) if isinstance(err.schema, dict) else None
        found.append(f"{dotted(err.absolute_path)}: {custom or err.message}")
    if isinstance(doc, dict):
        for ref in schema.get("x-references", []):
            src, dst = doc.get(ref["from"]), doc.get(ref["values_in_keys_of"])
            if isinstance(src, dict) and isinstance(dst, dict):
                for k, v in src.items():
                    if v not in ref.get("except", []) and v not in dst:
                        found.append(f"{ref['from']}.{k}: refers to {v!r}, which is not defined under {ref['values_in_keys_of']}")
    seen, unique = set(), []
    for f in found:
        if f not in seen:
            seen.add(f)
            unique.append(f)
    return unique


# --------------------------------------------------------------------------- sql
def lit(s):
    return "'" + s.replace("'", "''") + "'"


def to_sql(app, doc, schema):
    keep = list(schema.get("x-seed-keep-existing", []))
    out = [f"-- generated by scripts/policy.py for application {app}", "BEGIN;"]
    for k in sorted(doc):
        v = lit(json.dumps(doc[k], sort_keys=True))
        head = f"INSERT INTO policy_config (app, key, value) VALUES ({lit(app)}, {lit(k)}, {v}::jsonb) ON CONFLICT (app, key) "
        out.append(head + ("DO NOTHING;" if k in keep else "DO UPDATE SET value = EXCLUDED.value;"))
    # a heading removed from the file must not stay active in the database (the kept keys are never deleted)
    keys = ", ".join(lit(k) for k in sorted(set(doc) | set(keep)))
    out.append(f"DELETE FROM policy_config WHERE app = {lit(app)} AND key NOT IN ({keys});")
    out.append("COMMIT;")
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------- main
def main(argv):
    ap = argparse.ArgumentParser(prog="policy.py", description="Validate a policy file, or print the SQL that loads it.")
    ap.add_argument("command", choices=["validate", "sql"])
    ap.add_argument("file", nargs="?")
    ap.add_argument("--app", default="kube-resolve")
    ap.add_argument("--schema")
    a = ap.parse_intermixed_args(argv[1:])

    if not APP_RE.match(a.app):
        print(f"--app must be lowercase letters, digits and dashes, starting with a letter: {a.app!r}", file=sys.stderr)
        return 2
    path = a.file or os.path.join(ROOT, "policies", a.app, "policy.yaml")
    schema_path = a.schema or os.path.join(ROOT, "policies", a.app, "schema.json")
    try:
        with open(schema_path, encoding="utf-8") as f:
            schema = json.load(f)
        Draft202012Validator.check_schema(schema)
    except (OSError, ValueError, SchemaError) as e:
        print(f"cannot use the schema {schema_path}: {e}", file=sys.stderr)
        return 2
    keep = schema.get("x-seed-keep-existing", [])
    if not isinstance(keep, list) or not set(keep) <= set(schema.get("properties", {})):
        print(f"{schema_path}: x-seed-keep-existing must list keys that the schema defines", file=sys.stderr)
        return 2
    try:
        doc = load_yaml(path)
    except (OSError, yaml.YAMLError) as e:
        print(f"cannot read {path}: {e}", file=sys.stderr)
        return 1
    found = problems(doc, schema)
    if found:
        print(f"{path} is not valid for application {a.app}:", file=sys.stderr)
        for x in found:
            print("  - " + x, file=sys.stderr)
        return 1
    if a.command == "sql":
        sys.stdout.write(to_sql(a.app, doc, schema))
    else:
        print(f"{path} is valid for application {a.app}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
