
// Code node: Check and return
// Mode: Run Once for All Items

const s = $input.first().json;
const problems = [];

const get = (path) =>
  path.split('.').reduce(
    (obj, key) => obj == null ? undefined : obj[key],
    s
  );

const isPresent = (v) =>
  v !== undefined && v !== null && v !== '';

const need = (path, test, hint) => {
  const v = get(path);

  if (!isPresent(v)) {
    problems.push(`${path}: missing`);
    return;
  }

  if (!test(v)) {
    problems.push(`${path}: ${hint}`);
  }
};

// URL validation
const isUrl = (v) => {
  if (typeof v !== 'string') return false;

  const pattern = /^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?(?:\/[^\s]*)?$/;

  return pattern.test(v) && !v.endsWith('/');
};

// Cluster name
need(
  'cluster.name',
  v => typeof v === 'string' &&
       /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(v),
  'must be a valid lowercase cluster name'
);

// Kubernetes API
need(
  'cluster.api_url',
  isUrl,
  'must be a valid HTTP(S) URL without a trailing slash'
);

// Prometheus
need(
  'prometheus.url',
  isUrl,
  'must be a valid HTTP(S) URL without a trailing slash'
);

// Loki
need(
  'loki.url',
  isUrl,
  'must be a valid HTTP(S) URL without a trailing slash'
);

// Incident configuration
need(
  'incident.reopen_window_minutes',
  v => Number.isInteger(v) && v >= 1 && v <= 10080,
  'must be an integer between 1 and 10080'
);

// Diagnosis tuning (optional group). Every key is optional: a missing key keeps the default in the snippet, a wrong one is rejected here.
const opt = (path, test, hint) => {
  const v = get(path);
  if (isPresent(v) && !test(v)) problems.push(`${path}: ${hint}`);
};
const intIn = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const numIn = (lo, hi) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
opt('diagnosis.lookback_minutes', intIn(5, 240), 'must be an integer between 5 and 240');
opt('diagnosis.recent_rollout_minutes', intIn(1, 1440), 'must be an integer between 1 and 1440');
opt('diagnosis.cpu_near_limit_ratio', numIn(0.1, 1), 'must be a number between 0.1 and 1');
opt('diagnosis.memory_near_limit_ratio', numIn(0.1, 1), 'must be a number between 0.1 and 1');
opt('diagnosis.max_pods', intIn(1, 10), 'must be an integer between 1 and 10');
opt('diagnosis.log_tail_lines', intIn(20, 2000), 'must be an integer between 20 and 2000');
opt('diagnosis.max_log_lines', intIn(10, 1000), 'must be an integer between 10 and 1000');
opt('diagnosis.max_log_bytes', intIn(1000, 100000), 'must be an integer between 1000 and 100000');
opt('diagnosis.max_events', intIn(1, 100), 'must be an integer between 1 and 100');

// Slack
need(
  'slack.alerts_channel_id',
  v => typeof v === 'string' &&
       /^[CGD][A-Z0-9]{8,}$/.test(v) &&
       v !== 'C0000000000',
  'must be a valid Slack channel ID'
);

// Public Grafana URL
need(
  'urls.grafana_public',
  isUrl,
  'must be a valid HTTP(S) URL without a trailing slash'
);

// Optional Prometheus public URL
const prometheusPublic = get('urls.prometheus_public');

if (isPresent(prometheusPublic) && !isUrl(prometheusPublic)) {
  problems.push(
    'urls.prometheus_public: must be a valid HTTP(S) URL without a trailing slash'
  );
}

// Fail if required settings are invalid
if (problems.length) {
  throw new Error('Settings invalid: ' + problems.join('; '));
}

// Return the complete settings object, including unknown/new properties
return [{
  json: {
    ok: true,
    data: s,
    error: null
  }
}];
