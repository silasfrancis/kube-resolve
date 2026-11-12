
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
