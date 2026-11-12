// Code node "Check and return"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 17 settings, after the Set node "Values" (JSON mode). The Set node holds every shared, non-secret value;
// this node refuses to return anything when a value is missing or looks wrong, so a typo fails here, with the
// name of the setting, instead of as "undefined" inside a URL somewhere else.
// Output: { ok: true, data: <the settings>, error: null }. On a problem it THROWS (workflow 17 fails, the caller fails
// with it): callers must not carry on with a guessed value. Secrets never go here (tokens stay in n8n credentials).
const s = $input.first().json;
const get = (path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), s);
const problems = [];

const need = (path, test, hint) => {
  const v = get(path);
  if (v === undefined || v === null || v === '') { problems.push(`${path}: missing`); return; }
  if (!test(v)) problems.push(`${path}: ${hint}`);
};
const url = (v) => typeof v === 'string' && /^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*[^\s/])?$/.test(v);   // no trailing slash

need('cluster.name', (v) => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(v), 'lowercase letters, digits and dashes only (it is part of every fingerprint)');
need('k8s.api_url', url, 'must be http(s)://host[:port] with no trailing slash');
need('prometheus.url', url, 'must be http(s)://host[:port] with no trailing slash');
need('loki.url', url, 'must be http(s)://host[:port] with no trailing slash');
need('incident.reopen_window_minutes', (v) => Number.isInteger(v) && v >= 1 && v <= 10080, 'a whole number of minutes between 1 and 10080');
need('slack.alerts_channel_id', (v) => /^[CGD][A-Z0-9]{8,}$/.test(v) && v !== 'C0000000000', 'a Slack channel ID (not the name), and not the placeholder');
need('urls.grafana', url, 'must be http(s)://host[:port] with no trailing slash');
if (get('urls.prometheus_public') && !url(get('urls.prometheus_public'))) problems.push('urls.prometheus_public: must be http(s)://host[:port] with no trailing slash (or empty)');

if (problems.length) throw new Error('settings invalid: ' + problems.join('; '));
return [{ json: { ok: true, data: s, error: null } }];
