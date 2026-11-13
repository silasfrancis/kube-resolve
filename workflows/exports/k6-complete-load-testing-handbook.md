# Grafana k6: Complete Load Testing Handbook

> A practical reference for learning, designing, running, analyzing, and
> automating performance tests with Grafana k6.
>
> **Audience:** Beginners through DevOps, Platform, SRE, QA, and
> performance engineers\
> **Last reviewed:** November 2026\
> **Primary language:** JavaScript (k6's supported JavaScript runtime)

------------------------------------------------------------------------

## Table of contents

1.  [Introduction to k6](#1-introduction-to-k6)
2.  [Performance-testing concepts](#2-performance-testing-concepts)
3.  [Installation and first run](#3-installation-and-first-run)
4.  [How k6 scripts work](#4-how-k6-scripts-work)
5.  [JavaScript essentials for k6](#5-javascript-essentials-for-k6)
6.  [The k6 execution lifecycle](#6-the-k6-execution-lifecycle)
7.  [HTTP testing](#7-http-testing)
8.  [Checks, assertions, and
    failures](#8-checks-assertions-and-failures)
9.  [Metrics and thresholds](#9-metrics-and-thresholds)
10. [Virtual users, iterations, and
    executors](#10-virtual-users-iterations-and-executors)
11. [Scenarios and realistic user
    journeys](#11-scenarios-and-realistic-user-journeys)
12. [Test data and reusable code](#12-test-data-and-reusable-code)
13. [Authentication, cookies, and
    sessions](#13-authentication-cookies-and-sessions)
14. [Tags, groups, and result
    organization](#14-tags-groups-and-result-organization)
15. [Test configuration and command-line
    options](#15-test-configuration-and-command-line-options)
16. [Test result outputs and
    analysis](#16-test-result-outputs-and-analysis)
17. [Browser performance testing](#17-browser-performance-testing)
18. [Other protocols and extensions](#18-other-protocols-and-extensions)
19. [Running k6 with Docker and
    Kubernetes](#19-running-k6-with-docker-and-kubernetes)
20. [CI/CD automation](#20-cicd-automation)
21. [Advanced performance-testing
    practices](#21-advanced-performance-testing-practices)
22. [Troubleshooting](#22-troubleshooting)
23. [A practical k6 project
    structure](#23-a-practical-k6-project-structure)
24. [End-to-end example: API load
    test](#24-end-to-end-example-api-load-test)
25. [End-to-end example: Kubernetes service
    test](#25-end-to-end-example-kubernetes-service-test)
26. [Function and module reference](#26-function-and-module-reference)
27. [Learning path and checklist](#27-learning-path-and-checklist)
28. [Official documentation and further
    reading](#28-official-documentation-and-further-reading)

------------------------------------------------------------------------

# 1. Introduction to k6

## 1.1 What is k6?

**Grafana k6** is an open-source load and performance-testing tool. It
allows you to generate controlled traffic against an application, API,
website, or service and measure how that system behaves under different
workloads.

You write test scripts in JavaScript, define how traffic should be
generated, execute the test, and inspect the resulting metrics.

Typical use cases include:

-   Measuring API response times.
-   Finding the number of concurrent users an application can handle.
-   Detecting performance regressions before deployment.
-   Testing whether an application meets its service-level objectives
    (SLOs).
-   Testing an application's behavior during traffic spikes.
-   Measuring performance over an extended period.
-   Validating Kubernetes services, ingress controllers, and
    infrastructure.
-   Running repeatable performance tests in CI/CD pipelines.

k6 is not simply a tool that sends many HTTP requests. It is a
programmable load generator with execution scheduling, metrics,
assertions, thresholds, scenarios, and output integrations.

## 1.2 How k6 works

A simplified flow:

``` text
             Test script (JavaScript)
                       |
                       v
                k6 CLI / Runner
                       |
             Scenario / Executor
                       |
          +------------+------------+
          |            |            |
          v            v            v
        VU 1          VU 2          VU N
          |            |            |
          +------------+------------+
                       |
                       v
                Target application
                       |
                       v
             HTTP responses / errors
                       |
                       v
                k6 metric engine
                       |
          +------------+------------+
          |            |            |
          v            v            v
       Checks       Thresholds     Metrics
          |            |            |
          +------------+------------+
                       |
                       v
             Terminal / JSON / Grafana
```

A **Virtual User (VU)** executes your test code. An iteration is one
execution of the VU's scenario function. The executor determines when
iterations start and how many VUs are available.

For example:

``` javascript
import http from 'k6/http';

export const options = {
  vus: 10,
  duration: '30s',
};

export default function () {
  http.get('https://test.k6.io');
}
```

This runs ten concurrent VUs for approximately 30 seconds. Each VU
repeatedly executes the default function.

## 1.3 Why use k6?

-   Test scripts are code, so they can be version-controlled and
    reviewed.
-   It integrates with CI/CD and observability platforms.
-   It supports several workload models.
-   It has built-in HTTP, WebSocket, browser, and other protocol
    capabilities.
-   It provides built-in and custom metrics.
-   It can run locally, in containers, and in Kubernetes.
-   It supports extensions for additional protocols and capabilities.

## 1.4 k6 OSS versus Grafana Cloud k6

  -----------------------------------------------------------------------
  Capability              k6 OSS                  Grafana Cloud k6
  ----------------------- ----------------------- -----------------------
  Local test execution    Yes                     Yes

  JavaScript test scripts Yes                     Yes

  Checks and thresholds   Yes                     Yes

  Local metrics and       Yes                     Yes
  summaries                                       

  Local JSON output       Yes                     Yes

  Managed result storage  You provide the backend Included in the service
  and dashboards                                  

  Managed distributed     Self-managed            Cloud offering
  load generation         infrastructure          

  Team collaboration and  Self-managed            Cloud features
  managed analysis                                
  -----------------------------------------------------------------------

You can learn and perform substantial testing with the open-source CLI.
A cloud account is not required for ordinary local tests.

------------------------------------------------------------------------

# 2. Performance-testing concepts

Before writing scripts, understand what you are trying to measure.

## 2.1 Response time / latency

The time taken for a request to complete.

Example:

-   Request starts at 10:00:00.000.
-   Response completes at 10:00:00.250.
-   Response time is approximately 250 milliseconds.

A low average response time does not necessarily mean an application is
fast for everyone. Percentiles are important.

## 2.2 Percentiles

Percentiles describe the distribution of observed response times.

  Metric   Meaning
  -------- --------------------------------------------------------
  p(50)    Median: 50% of observations are at or below this value
  p(90)    90% of observations are at or below this value
  p(95)    95% of observations are at or below this value
  p(99)    99% of observations are at or below this value

Example:

``` text
http_req_duration:
  avg=180ms
  med=120ms
  p(90)=280ms
  p(95)=420ms
  p(99)=900ms
  max=1800ms
```

The average is 180 ms, but 5% of requests take longer than 420 ms. The
p(99) indicates a much slower tail.

For most production API tests, p(95) and p(99) are more informative than
average latency alone.

## 2.3 Throughput

Throughput is the amount of work a system completes over time.

Examples:

-   Requests per second (RPS).
-   Transactions per second (TPS).
-   Jobs processed per minute.

Do not confuse throughput with concurrent users. Ten users can generate
very different request rates depending on how quickly they iterate and
how much waiting they perform.

## 2.4 Error rate

The proportion of requests or operations that fail.

For example:

``` text
Total requests: 10,000
Failed requests: 100

Error rate = 100 / 10,000 * 100
           = 1%
```

An HTTP 500 response is an application/server error. A connection
refusal is a transport-level failure. Both matter, but they are
different failure modes.

## 2.5 Concurrency

The number of operations or users active at the same time.

In k6, VUs represent concurrent script workers. They are not equivalent
to real human users in every respect: one VU can make multiple requests,
and an iteration can include several requests and pauses.

## 2.6 Think time

The time a user spends between actions.

For example:

``` javascript
http.get(`${BASE_URL}/products`);
sleep(2);
http.get(`${BASE_URL}/cart`);
```

The two-second pause models a user reading or thinking. It is not server
response time.

Do not add arbitrary sleeps to arrival-rate scenarios; those executors
already control iteration start rates.

## 2.7 Open-model versus closed-model load

**Closed model:** A fixed number of users repeatedly perform work. When
the application slows down, users complete iterations less frequently,
so offered traffic can decrease.

Common executor: `constant-vus`, `ramping-vus`.

**Open model:** Iterations are scheduled at a defined arrival rate,
independently of the system's response time, subject to available VUs.

Common executors: `constant-arrival-rate`, `ramping-arrival-rate`.

Use a closed model when you want to model a known number of active
users. Use an open model when you want to model an arrival rate, such as
100 new transactions per second.

## 2.8 The main performance test types

  -----------------------------------------------------------------------
  Test type               Goal                    Example
  ----------------------- ----------------------- -----------------------
  Smoke                   Confirm the test and    1 VU for 30 seconds
                          system work at minimal  
                          load                    

  Load                    Measure expected normal 50 VUs for 10 minutes
                          or peak workload        

  Stress                  Increase load beyond    Ramp from 50 to 500 VUs
                          expected capacity       

  Spike                   Test sudden traffic     Jump from 10 to 300 VUs
                          increases               

  Soak/endurance          Find issues over a long 100 VUs for 4 hours
                          period                  

  Breakpoint/capacity     Find the maximum        Increase arrival rate
                          sustainable workload    until SLOs fail

  Scalability             Observe how performance Compare 2, 4, and 8
                          changes as resources    replicas
                          scale                   
  -----------------------------------------------------------------------

A smoke test should come before a large test. Never start with hundreds
of VUs just to see whether the system survives.

------------------------------------------------------------------------

# 3. Installation and first run

## 3.1 Windows

The official installation methods include package managers and the
downloadable binary.

Using Chocolatey:

``` powershell
choco install k6
```

Using winget, if the package is available in your configured sources:

``` powershell
winget install k6 --source winget
```

Verify:

``` powershell
k6 version
```

If you install from the official MSI or archive, ensure the k6
executable is on your PATH.

## 3.2 Ubuntu / Debian Linux

Follow the current official Grafana installation instructions for your
distribution. The repository and package instructions can change, so use
the official installation page rather than copying an old repository key
or package URL.

After installation:

``` bash
k6 version
```

## 3.3 macOS

With Homebrew:

``` bash
brew install k6
```

Verify:

``` bash
k6 version
```

## 3.4 Docker

You can run k6 without installing it on the host:

``` bash
docker run --rm -i grafana/k6 run - < script.js
```

Mount a directory containing scripts:

``` bash
docker run --rm -v "$PWD:/scripts" grafana/k6 run /scripts/test.js
```

On PowerShell, use a path format appropriate to Docker Desktop:

``` powershell
docker run --rm -v "${PWD}:/scripts" grafana/k6 run /scripts/test.js
```

For repeatable environments, pin a tested k6 image version instead of
relying indefinitely on `latest`.

## 3.5 Create your first script

Create `first-test.js`:

``` javascript
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 1,
  duration: '30s',
};

export default function () {
  const response = http.get('https://test.k6.io');

  check(response, {
    'status is 200': (r) => r.status === 200,
    'response has a body': (r) => r.body && r.body.length > 0,
  });

  sleep(1);
}
```

Run:

``` bash
k6 run first-test.js
```

What happens:

1.  k6 loads the script.
2.  It initializes the imported modules and options.
3.  It starts one VU.
4.  The VU sends an HTTP GET request.
5.  The checks evaluate the response.
6.  The VU sleeps for one second.
7.  It repeats until the duration ends.
8.  k6 prints a summary.

## 3.6 Useful first-run commands

``` bash
k6 version
k6 help
k6 run first-test.js
k6 run --vus 5 --duration 1m first-test.js
k6 run --iterations 20 first-test.js
k6 run --vus 1 --duration 10s --http-debug=full first-test.js
```

`--http-debug=full` is useful for diagnosing requests, but it can
produce sensitive or very large logs. Avoid using it in normal
high-volume tests.

------------------------------------------------------------------------

# 4. How k6 scripts work

A basic k6 script commonly contains:

``` javascript
import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  vus: 5,
  duration: '1m',
};

export function setup() {
  // Runs once before VUs start.
  return { message: 'shared setup data' };
}

export default function (data) {
  // Runs repeatedly for each VU.
  const response = http.get('https://test.k6.io');

  check(response, {
    'status is 200': (r) => r.status === 200,
  });

  sleep(1);
}

export function teardown(data) {
  // Runs once after VUs finish.
}
```

The important elements are:

-   `import`: loads k6 modules or local modules.
-   `options`: configures test execution.
-   `setup()`: prepares shared test data before the VUs execute.
-   `default function`: the default VU workload.
-   `teardown()`: performs cleanup after VUs finish.
-   `handleSummary()`: optionally customizes end-of-test summary output.

You can export multiple scenario functions and select them through
scenario configuration.

## 4.1 `default`

The default exported function is the workload executed by the default
scenario.

``` javascript
export default function () {
  // One iteration's work.
}
```

An iteration is not necessarily one HTTP request. It can contain many
requests, checks, groups, and other operations.

## 4.2 `options`

`options` controls how k6 executes the test.

``` javascript
export const options = {
  vus: 10,
  duration: '2m',
  thresholds: {
    http_req_failed: ['rate<0.01'],
  },
};
```

Options can also be supplied through CLI flags or environment variables.
Where the same option is defined in several places, k6 follows its
documented precedence rules.

## 4.3 `setup()`

Runs once before the VUs start.

Typical uses:

-   Create test records.
-   Obtain a test token.
-   Prepare shared configuration.
-   Validate that a target is reachable.

``` javascript
export function setup() {
  return {
    baseUrl: 'https://api.example.test',
    token: 'test-token',
  };
}

export default function (data) {
  // data is the value returned by setup().
}
```

The returned value is serialized and made available to VUs. Do not use
it as a mutable shared-memory store. VUs should not expect changes made
by one VU to be visible to another.

## 4.4 `teardown()`

Runs once after VU execution completes, if teardown is enabled and the
test reaches the normal lifecycle completion.

``` javascript
export function teardown(data) {
  console.log(`Finished test against ${data.baseUrl}`);
}
```

Use it for cleanup of test data created by `setup()`. Do not depend on
teardown for critical cleanup if the process or machine may be forcibly
terminated.

## 4.5 `handleSummary()`

Allows you to customize the end-of-test summary and write output files.

``` javascript
export function handleSummary(data) {
  return {
    stdout: JSON.stringify(data, null, 2),
    'summary.json': JSON.stringify(data, null, 2),
  };
}
```

The returned object maps output destinations to content. `stdout` writes
to standard output; a filename writes to a file.

------------------------------------------------------------------------

# 5. JavaScript essentials for k6

k6 scripts use JavaScript, but the runtime is not Node.js.

Do not assume that Node APIs such as `fs`, `process`, `http`, or
arbitrary npm packages work in a standard k6 script. Use the supported
k6 modules and documented extensions.

## 5.1 Variables

``` javascript
const baseUrl = 'https://api.example.test';
let requestCount = 0;
```

Prefer `const` unless reassignment is required.

## 5.2 Objects

``` javascript
const user = {
  username: 'load-test-user',
  role: 'reader',
};

console.log(user.username);
```

## 5.3 Arrays

``` javascript
const paths = ['/health', '/ready', '/metrics'];

for (const path of paths) {
  console.log(path);
}
```

## 5.4 Functions

``` javascript
function buildUrl(baseUrl, path) {
  return `${baseUrl}${path}`;
}
```

## 5.5 Arrow functions

``` javascript
const isSuccessful = (response) => response.status === 200;
```

Checks commonly use arrow functions.

## 5.6 Conditional logic

``` javascript
if (response.status === 200) {
  console.log('Request succeeded');
} else {
  console.log(`Unexpected status: ${response.status}`);
}
```

## 5.7 JSON

``` javascript
const payload = {
  name: 'load-test-record',
  enabled: true,
};

const body = JSON.stringify(payload);
const parsed = JSON.parse(body);
```

## 5.8 Random values

``` javascript
const id = Math.floor(Math.random() * 100000);
```

For reproducible pseudo-random sequences, use:

``` javascript
import { randomSeed } from 'k6';

randomSeed(12345);
```

Place initialization-level setup appropriately. A fixed seed can make
data generation reproducible, but it does not make a test deterministic
if server behavior, scheduling, or external systems vary.

## 5.9 Date and time

``` javascript
const timestamp = new Date().toISOString();
console.log(timestamp);
```

Use timestamps to identify generated records, but avoid putting unique
IDs into metric tags because that creates high-cardinality metrics.

## 5.10 Files

The built-in `open()` function reads files during the init context:

``` javascript
const payload = open('./payload.json');
```

For larger datasets, investigate `SharedArray` or the experimental
filesystem module documented for your k6 version. Avoid loading enormous
files separately into every VU.

------------------------------------------------------------------------

# 6. The k6 execution lifecycle

The lifecycle has four important stages:

``` text
Init context
    |
    v
setup()
    |
    v
VU code (default or scenario function)
    |
    v
teardown()
    |
    v
handleSummary()
```

## 6.1 Init context

Runs while k6 initializes the script. This is where you:

-   Import modules.
-   Define options.
-   Read files using `open()`.
-   Initialize module-level constants and data structures.

HTTP requests should not be performed in init context.

## 6.2 Setup context

Runs once before VUs begin. Use it for one-time preparation, not for
generating the full workload.

## 6.3 VU context

Each VU repeatedly executes its configured function. VUs have their own
JavaScript execution context. Do not assume ordinary global variables
are shared mutable state across VUs.

## 6.4 Teardown context

Runs after VU execution. It receives the setup return value.

## 6.5 Important lifecycle restrictions

-   `open()` is an init-context function.
-   HTTP requests belong in VU code or supported lifecycle contexts.
-   `setup()` and `teardown()` are not called once per iteration.
-   A VU's local variables are not a cross-VU coordination mechanism.
-   A test can be interrupted before cleanup completes.

Official reference: [Test
lifecycle](https://grafana.com/docs/k6/latest/using-k6/test-lifecycle/).

------------------------------------------------------------------------

# 7. HTTP testing

The built-in `k6/http` module is the most common way to test REST APIs
and HTTP services.

Import it:

``` javascript
import http from 'k6/http';
```

## 7.1 GET

``` javascript
const response = http.get('https://api.example.test/health');
```

## 7.2 POST with JSON

``` javascript
const payload = JSON.stringify({
  name: 'test-user',
  email: 'test@example.test',
});

const params = {
  headers: {
    'Content-Type': 'application/json',
  },
};

const response = http.post(
  'https://api.example.test/users',
  payload,
  params
);
```

## 7.3 PUT

``` javascript
const response = http.put(
  'https://api.example.test/users/123',
  JSON.stringify({ name: 'updated-user' }),
  {
    headers: { 'Content-Type': 'application/json' },
  }
);
```

## 7.4 PATCH

``` javascript
const response = http.patch(
  'https://api.example.test/users/123',
  JSON.stringify({ enabled: false }),
  {
    headers: { 'Content-Type': 'application/json' },
  }
);
```

## 7.5 DELETE

``` javascript
const response = http.del('https://api.example.test/users/123');
```

## 7.6 HEAD and OPTIONS

``` javascript
const headResponse = http.head('https://api.example.test/health');
const optionsResponse = http.options('https://api.example.test/users');
```

## 7.7 Generic request

``` javascript
const response = http.request(
  'GET',
  'https://api.example.test/health',
  null,
  { tags: { endpoint: 'health' } }
);
```

## 7.8 Request parameters

The third argument is a request-parameters object.

``` javascript
const response = http.get('https://api.example.test/data', {
  headers: {
    Authorization: 'Bearer test-token',
    Accept: 'application/json',
  },
  tags: {
    endpoint: 'data',
    service: 'catalog',
  },
  timeout: '10s',
  redirects: 3,
});
```

Common parameters include:

  Parameter        Purpose
  ---------------- ---------------------------------------------------
  `headers`        Request headers
  `cookies`        Request cookies
  `tags`           Add metric tags
  `timeout`        Request timeout
  `redirects`      Maximum redirects for this request
  `auth`           HTTP authentication configuration where supported
  `responseType`   Control response handling where supported
  `compression`    Request compression configuration where supported

Check the current HTTP API reference for the exact supported parameter
set.

## 7.9 Inspecting responses

A response object commonly exposes:

``` javascript
response.status
response.status_text
response.body
response.headers
response.cookies
response.timings
response.url
response.error
response.error_code
response.proto
```

Example:

``` javascript
console.log(`Status: ${response.status}`);
console.log(`Body: ${response.body}`);
console.log(`Duration: ${response.timings.duration}ms`);
```

Do not print full response bodies for every request in a large load
test. Logging can become a bottleneck and expose sensitive information.

## 7.10 HTTP timings

`response.timings` contains timing components such as:

-   `blocked`: time waiting for a free TCP connection slot.
-   `connecting`: time spent establishing a TCP connection.
-   `tls_handshaking`: time spent negotiating TLS.
-   `sending`: time spent sending request data.
-   `waiting`: time waiting for the server response (time to first
    byte).
-   `receiving`: time spent receiving response data.
-   `duration`: total request duration.

Example:

``` javascript
const response = http.get(`${BASE_URL}/health`);

console.log({
  total: response.timings.duration,
  waiting: response.timings.waiting,
  connecting: response.timings.connecting,
  receiving: response.timings.receiving,
});
```

These timings help distinguish slow application processing from
connection setup or data transfer delays.

## 7.11 Multiple requests with `http.batch()`

`http.batch()` sends multiple requests concurrently, subject to k6's
batch connection limits.

``` javascript
const responses = http.batch([
  ['GET', `${BASE_URL}/users`],
  ['GET', `${BASE_URL}/products`],
  ['GET', `${BASE_URL}/health`],
]);

check(responses[0], {
  'users returned 200': (r) => r.status === 200,
});

check(responses[1], {
  'products returned 200': (r) => r.status === 200,
});
```

You can also pass request objects. Use batching when the user journey
genuinely makes independent requests concurrently. Do not batch requests
that depend on one another.

## 7.12 Redirects

k6 follows redirects by default, subject to its configured redirect
limit.

``` javascript
const response = http.get(`${BASE_URL}/login`, {
  redirects: 0,
});
```

Use `redirects: 0` when you need to inspect the original redirect
response.

## 7.13 Response body handling

By default, k6 collects response bodies. For high-volume tests where the
body is not needed:

``` javascript
export const options = {
  discardResponseBodies: true,
};
```

If you need to inspect a body for a particular request, configure
response handling appropriately for that request. Do not discard bodies
globally when checks depend on parsing them.

## 7.14 Connection reuse

HTTP keep-alive and connection reuse affect results. Realistic tests
normally allow connection reuse. Disabling reuse can significantly
increase connection and TLS overhead and should only be done when that
behavior is what you intend to test.

------------------------------------------------------------------------

# 8. Checks, assertions, and failures

## 8.1 What is a check?

A check evaluates a condition and records whether it passed or failed.

``` javascript
import { check } from 'k6';

check(response, {
  'status is 200': (r) => r.status === 200,
  'response is JSON': (r) =>
    r.headers['Content-Type'] &&
    r.headers['Content-Type'].includes('application/json'),
});
```

A failed check does **not**, by itself, stop the iteration or make the
overall k6 process exit unsuccessfully.

## 8.2 Check a response body

``` javascript
check(response, {
  'contains expected message': (r) =>
    r.body.includes('healthy'),
});
```

## 8.3 Parse JSON

``` javascript
const body = response.json();

check(body, {
  'has user ID': (data) => data.id !== undefined,
  'user is enabled': (data) => data.enabled === true,
});
```

You can also select a JSON field:

``` javascript
const userId = response.json('data.id');
```

Only parse JSON when the response is expected to contain valid JSON.
Handle malformed or unexpected responses deliberately.

## 8.4 `fail()`

`fail()` aborts the current VU iteration immediately.

``` javascript
import { fail } from 'k6';

if (response.status !== 200) {
  fail(`Health endpoint failed: ${response.status}`);
}
```

It does not stop every VU in the entire test.

## 8.5 `throw`

JavaScript exceptions can also stop the current iteration:

``` javascript
if (!response.body) {
  throw new Error('Response body is empty');
}
```

Use `check()` for measurable assertions and explicit failure logic for
conditions that make the rest of the current iteration impossible.

## 8.6 Checks versus thresholds

  -----------------------------------------------------------------------
  Checks                              Thresholds
  ----------------------------------- -----------------------------------
  Validate individual responses or    Evaluate aggregate metrics
  values                              

  Record pass/fail counts             Define test-wide success criteria

  Do not automatically fail the test  Can make the test exit with a
  process                             non-zero status

  Example: status is 200              Example: p(95) under 300 ms
  -----------------------------------------------------------------------

Use both.

------------------------------------------------------------------------

# 9. Metrics and thresholds

## 9.1 Built-in metrics

Important HTTP metrics:

  ----------------------------------------------------------------------------
  Metric                       Type                    Meaning
  ---------------------------- ----------------------- -----------------------
  `http_reqs`                  Counter                 Total HTTP requests

  `http_req_duration`          Trend                   Total request duration,
                                                       excluding initial
                                                       blocked time

  `http_req_failed`            Rate                    Fraction of requests
                                                       considered failed

  `http_req_waiting`           Trend                   Time to first byte

  `http_req_connecting`        Trend                   TCP connection time

  `http_req_tls_handshaking`   Trend                   TLS handshake time

  `http_req_sending`           Trend                   Time sending request

  `http_req_receiving`         Trend                   Time receiving response

  `http_req_blocked`           Trend                   Time waiting for a free
                                                       connection slot

  `iterations`                 Counter                 Completed iterations

  `iteration_duration`         Trend                   Iteration duration

  `vus`                        Gauge                   Current active VUs

  `vus_max`                    Gauge                   Maximum available VUs

  `checks`                     Rate                    Check pass rate

  `data_sent`                  Counter                 Bytes sent

  `data_received`              Counter                 Bytes received
  ----------------------------------------------------------------------------

Metric definitions and units should always be interpreted using the
current official metric reference.

## 9.2 Custom metrics

Import metric types from `k6/metrics`.

### Counter

Counts accumulated values.

``` javascript
import { Counter } from 'k6/metrics';

const successfulOrders = new Counter('successful_orders');

export default function () {
  // After a successful order:
  successfulOrders.add(1);
}
```

### Gauge

Tracks values such as current queue depth or a measured value.

``` javascript
import { Gauge } from 'k6/metrics';

const queueDepth = new Gauge('queue_depth');

export default function () {
  queueDepth.add(12);
}
```

### Rate

Measures the fraction of non-zero values.

``` javascript
import { Rate } from 'k6/metrics';

const businessErrors = new Rate('business_errors');

export default function () {
  businessErrors.add(false); // no business error
  businessErrors.add(true);  // business error
}
```

### Trend

Stores observations and calculates statistical values such as average
and percentiles.

``` javascript
import { Trend } from 'k6/metrics';

const checkoutDuration = new Trend('checkout_duration');

export default function () {
  const start = Date.now();

  // Perform checkout workflow.

  checkoutDuration.add(Date.now() - start);
}
```

For precise request-level timings, prefer the timing metrics already
collected by k6.

## 9.3 Thresholds

Thresholds define whether a test passes or fails.

``` javascript
export const options = {
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300', 'p(99)<800'],
  },
};
```

Interpretation:

-   Fewer than 1% of requests may fail.
-   95% of requests must complete in under 300 ms.
-   99% of requests must complete in under 800 ms.

Threshold expressions depend on the metric type.

## 9.4 Thresholds by tag

``` javascript
export const options = {
  thresholds: {
    'http_req_duration{endpoint:health}': ['p(95)<100'],
    'http_req_duration{endpoint:orders}': ['p(95)<500'],
  },
};
```

The request must carry the corresponding tag:

``` javascript
http.get(`${BASE_URL}/health`, {
  tags: { endpoint: 'health' },
});
```

## 9.5 Abort a test when a threshold fails

``` javascript
export const options = {
  thresholds: {
    http_req_duration: [
      {
        threshold: 'p(99)<2000',
        abortOnFail: true,
        delayAbortEval: '30s',
      },
    ],
  },
};
```

This can stop a test early after a threshold violation, subject to the
evaluation behavior of the selected execution environment.

Do not use early abort thresholds carelessly in a test intended to
measure the full failure curve.

## 9.6 A sensible starting SLO

Example only; adapt to the application:

``` javascript
export const options = {
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: [
      'p(95)<500',
      'p(99)<1000',
    ],
  },
};
```

Do not copy these values as universal standards. Set thresholds from
actual product requirements, baseline measurements, and user experience
expectations.

------------------------------------------------------------------------

# 10. Virtual users, iterations, and executors

## 10.1 Virtual users (VUs)

A VU is a worker that executes a test function.

``` javascript
export const options = {
  vus: 20,
  duration: '1m',
};
```

This configures 20 concurrent VUs.

A VU is not necessarily one TCP connection, one request, or one real
person.

## 10.2 Iterations

One iteration is one complete execution of the configured function.

``` javascript
export default function () {
  http.get(`${BASE_URL}/health`);
  http.get(`${BASE_URL}/ready`);
}
```

One iteration here contains two HTTP requests.

## 10.3 `constant-vus`

A fixed number of VUs execute as many iterations as possible during the
configured duration.

``` javascript
export const options = {
  scenarios: {
    steady_users: {
      executor: 'constant-vus',
      vus: 20,
      duration: '2m',
    },
  },
};
```

Use this for a steady population of active users.

## 10.4 `ramping-vus`

Gradually increases or decreases the number of VUs.

``` javascript
export const options = {
  scenarios: {
    ramping_users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 10 },
        { duration: '2m', target: 50 },
        { duration: '1m', target: 100 },
        { duration: '1m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
};
```

Useful for stress tests and observing behavior at different concurrency
levels.

## 10.5 `constant-arrival-rate`

Starts a fixed number of iterations per time unit, independently of
response time, while sufficient VUs are available.

``` javascript
export const options = {
  scenarios: {
    api_traffic: {
      executor: 'constant-arrival-rate',
      rate: 50,
      timeUnit: '1s',
      duration: '2m',
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
};
```

This targets 50 iteration starts per second. If one iteration makes
three requests, that can generate roughly 150 request starts per second,
assuming all three requests are made on every iteration.

Do not add `sleep()` at the end of an arrival-rate iteration to pace
traffic.

## 10.6 `ramping-arrival-rate`

Changes the iteration arrival rate over time.

``` javascript
export const options = {
  scenarios: {
    increasing_traffic: {
      executor: 'ramping-arrival-rate',
      startRate: 5,
      timeUnit: '1s',
      preAllocatedVUs: 20,
      maxVUs: 150,
      stages: [
        { duration: '1m', target: 20 },
        { duration: '2m', target: 50 },
        { duration: '2m', target: 100 },
        { duration: '1m', target: 0 },
      ],
    },
  },
};
```

Useful for progressively increasing offered traffic and finding a
capacity boundary.

## 10.7 `shared-iterations`

A fixed number of iterations are shared among a pool of VUs.

``` javascript
export const options = {
  scenarios: {
    finite_work: {
      executor: 'shared-iterations',
      vus: 10,
      iterations: 100,
      maxDuration: '5m',
    },
  },
};
```

Faster VUs may complete more iterations than slower VUs.

## 10.8 `per-vu-iterations`

Each VU executes an exact number of iterations.

``` javascript
export const options = {
  scenarios: {
    fixed_work_per_user: {
      executor: 'per-vu-iterations',
      vus: 10,
      iterations: 5,
      maxDuration: '5m',
    },
  },
};
```

This produces 50 total iterations if all VUs complete successfully.

## 10.9 Executor selection guide

  Goal                           Executor
  ------------------------------ -------------------------
  Fixed concurrent users         `constant-vus`
  Ramp concurrent users          `ramping-vus`
  Fixed iteration arrival rate   `constant-arrival-rate`
  Ramp iteration arrival rate    `ramping-arrival-rate`
  Fixed total iteration count    `shared-iterations`
  Fixed iterations per VU        `per-vu-iterations`

**Important:** An iteration arrival rate is not automatically the same
as an HTTP request rate. Calculate the number of requests made per
iteration.

## 10.10 Pre-allocated VUs and max VUs

Arrival-rate executors need enough VUs to start iterations at the target
rate.

-   `preAllocatedVUs`: VUs prepared before execution.
-   `maxVUs`: maximum VUs k6 may allocate to sustain the rate.

If k6 cannot start iterations at the configured rate, inspect the
`dropped_iterations` metric. Dropped iterations can indicate
insufficient VU capacity or a load generator that cannot keep up. They
do not automatically prove that the application is overloaded.

------------------------------------------------------------------------

# 11. Scenarios and realistic user journeys

A scenario defines a workload with its own executor, function,
environment variables, and tags.

## 11.1 Multiple scenarios

``` javascript
import http from 'k6/http';

export const options = {
  scenarios: {
    health_checks: {
      executor: 'constant-arrival-rate',
      exec: 'healthCheck',
      rate: 10,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 5,
    },

    user_requests: {
      executor: 'constant-vus',
      exec: 'userRequests',
      vus: 10,
      duration: '1m',
    },
  },
};

export function healthCheck() {
  http.get(`${__ENV.BASE_URL}/health`);
}

export function userRequests() {
  http.get(`${__ENV.BASE_URL}/users`);
}
```

## 11.2 Scenario-specific environment variables

``` javascript
export const options = {
  scenarios: {
    dev_test: {
      executor: 'constant-vus',
      vus: 5,
      duration: '30s',
      exec: 'runTest',
      env: {
        TARGET_PATH: '/dev-api',
      },
    },
  },
};
```

Inside the VU function, read `__ENV.TARGET_PATH`.

## 11.3 Scenario-specific tags

``` javascript
export const options = {
  scenarios: {
    checkout: {
      executor: 'constant-vus',
      vus: 10,
      duration: '1m',
      tags: { journey: 'checkout' },
    },
  },
};
```

## 11.4 Groups

Groups organize related operations in the output.

``` javascript
import { group } from 'k6';

export default function () {
  group('browse catalog', function () {
    http.get(`${BASE_URL}/products`);
    http.get(`${BASE_URL}/categories`);
  });

  group('view account', function () {
    http.get(`${BASE_URL}/account`);
  });
}
```

Groups help organize metrics and results. They do not create separate
VUs or automatically make requests concurrent.

------------------------------------------------------------------------

# 12. Test data and reusable code

## 12.1 Environment variables

Read values using `__ENV`:

``` javascript
const BASE_URL = __ENV.BASE_URL || 'https://test.k6.io';
```

Run:

``` bash
k6 run -e BASE_URL=https://staging.example.test test.js
```

PowerShell:

``` powershell
k6 run -e BASE_URL=https://staging.example.test test.js
```

Never hardcode production passwords, API secrets, or private tokens in a
committed script.

## 12.2 Read JSON data

`open()` reads a local file during initialization:

``` javascript
const users = JSON.parse(open('./data/users.json'));
```

Example `data/users.json`:

``` json
[
  { "username": "load-user-1", "password": "test-password-1" },
  { "username": "load-user-2", "password": "test-password-2" }
]
```

Select data:

``` javascript
export default function () {
  const user = users[__VU % users.length];
  // Use the selected user.
}
```

This is a simple example. If many VUs need a large dataset, use
`SharedArray` to avoid duplicating large data structures unnecessarily.

## 12.3 SharedArray

``` javascript
import { SharedArray } from 'k6/data';

const users = new SharedArray('users', function () {
  return JSON.parse(open('./data/users.json'));
});
```

`SharedArray` is designed for sharing read-only test data efficiently
across VUs.

Do not mutate its entries as a coordination mechanism.

## 12.4 Reusable modules

`config.js`:

``` javascript
export const BASE_URL =
  __ENV.BASE_URL || 'https://api.example.test';

export const DEFAULT_HEADERS = {
  Accept: 'application/json',
};
```

`helpers.js`:

``` javascript
import { check } from 'k6';

export function checkOk(response, label = 'request') {
  return check(response, {
    [`${label} returned 200`]: (r) => r.status === 200,
  });
}
```

`test.js`:

``` javascript
import http from 'k6/http';
import { BASE_URL, DEFAULT_HEADERS } from './config.js';
import { checkOk } from './helpers.js';

export default function () {
  const response = http.get(`${BASE_URL}/health`, {
    headers: DEFAULT_HEADERS,
  });

  checkOk(response, 'health');
}
```

Use relative module imports. Check module compatibility when using
third-party libraries.

## 12.5 Generate unique test data

``` javascript
function uniqueEmail() {
  return `load-${__VU}-${__ITER}-${Date.now()}@example.test`;
}
```

Use unique values when the application requires unique records. Ensure
the test does not create unbounded data in a real database.

## 12.6 Test-data hygiene

-   Use dedicated test accounts.
-   Use a staging environment where possible.
-   Make generated records identifiable.
-   Have a cleanup strategy.
-   Avoid sharing one account if concurrent logins invalidate sessions.
-   Do not expose secrets in logs or result files.
-   Keep data volume within the agreed test scope.

------------------------------------------------------------------------

# 13. Authentication, cookies, and sessions

## 13.1 Bearer token

``` javascript
const token = __ENV.API_TOKEN;

if (!token) {
  throw new Error('API_TOKEN is required');
}

const response = http.get(`${BASE_URL}/private`, {
  headers: {
    Authorization: `Bearer ${token}`,
  },
});
```

Run:

``` bash
k6 run -e API_TOKEN=your-test-token test.js
```

Environment variables can still be exposed through shell history,
process inspection, or CI logs. Use your CI secret store or a supported
secret source for sensitive credentials.

## 13.2 Basic authentication

``` javascript
const credentials = `${__ENV.USERNAME}:${__ENV.PASSWORD}`;
const encoded = encoding.b64encode(credentials);

const response = http.get(`${BASE_URL}/private`, {
  headers: {
    Authorization: `Basic ${encoded}`,
  },
});
```

Import the encoding module:

``` javascript
import encoding from 'k6/encoding';
```

Use Basic authentication only over TLS and only where the application
requires it.

## 13.3 Login and retrieve a token

``` javascript
import http from 'k6/http';
import { check } from 'k6';

export default function () {
  const login = http.post(
    `${BASE_URL}/login`,
    JSON.stringify({
      username: __ENV.USERNAME,
      password: __ENV.PASSWORD,
    }),
    {
      headers: { 'Content-Type': 'application/json' },
    }
  );

  check(login, {
    'login successful': (r) => r.status === 200,
  });

  const token = login.json('access_token');

  if (!token) {
    throw new Error('Login response did not contain access_token');
  }

  const profile = http.get(`${BASE_URL}/profile`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  check(profile, {
    'profile accessible': (r) => r.status === 200,
  });
}
```

For a realistic user workload, consider whether every iteration should
log in. Repeated authentication can overload the identity provider and
distort the workload if real users normally authenticate once per
session.

## 13.4 Cookies

k6 maintains a cookie jar for each VU.

``` javascript
const response = http.get(`${BASE_URL}/login`);
```

Cookies set by the server can be reused by later requests from that VU.

You can inspect cookies:

``` javascript
console.log(response.cookies);
```

You can also set cookies explicitly with request parameters or the
cookie jar API. Consult the cookie documentation for the supported
methods.

------------------------------------------------------------------------

# 14. Tags, groups, and result organization

Tags add metadata to metrics.

## 14.1 Request tags

``` javascript
http.get(`${BASE_URL}/orders`, {
  tags: {
    service: 'orders',
    endpoint: 'list-orders',
    environment: 'staging',
  },
});
```

## 14.2 Global tags

``` javascript
export const options = {
  tags: {
    project: 'kube-resolve',
    environment: 'staging',
  },
};
```

## 14.3 System tags

k6 automatically adds system tags such as method, status, URL, name,
scenario, and group where enabled.

You can configure which system tags are collected.

## 14.4 Avoid high-cardinality tags

Bad:

``` javascript
tags: {
  user_id: `user-${Math.random()}`,
  request_id: `${Date.now()}`,
}
```

This creates a large number of unique time series in many metrics
backends.

Better:

``` javascript
tags: {
  endpoint: 'get-user',
  operation: 'read',
}
```

Use tags for stable dimensions, not unique per-request identifiers.

------------------------------------------------------------------------

# 15. Test configuration and command-line options

## 15.1 Common options

``` javascript
export const options = {
  vus: 10,
  duration: '1m',
  iterations: 100,
  stages: [
    { duration: '30s', target: 10 },
    { duration: '1m', target: 30 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
  },
  discardResponseBodies: true,
  noConnectionReuse: false,
};
```

Do not combine shortcut settings such as `vus`/`duration` or `stages`
with scenario configurations without understanding how k6 resolves the
options. For complex tests, prefer explicit scenarios.

## 15.2 Useful CLI commands

``` bash
# Run a script
k6 run test.js

# Override VUs and duration
k6 run --vus 20 --duration 2m test.js

# Pass environment variables
k6 run -e BASE_URL=https://staging.example.test test.js

# Select a scenario
k6 run --scenario api_load test.js

# Write raw metrics to JSON
k6 run --out json=results.json test.js

# Export the summary
k6 run --summary-export=summary.json test.js

# Show HTTP debug information
k6 run --http-debug test.js

# Run one iteration for a smoke/functional check
k6 run --once test.js
```

`--once` is useful when you want to execute a configured script once
without replacing its scenario behavior with ad hoc VU/duration
shortcuts.

## 15.3 Configuration precedence

k6 options can be set in the script, configuration file, environment
variables, and CLI. The precedence is documented in the options
reference. When debugging unexpected load settings, inspect all four
sources.

## 15.4 Common options to understand

-   `vus`, `duration`, `iterations`: simple execution shortcuts.
-   `scenarios`: advanced workload definitions.
-   `thresholds`: pass/fail criteria.
-   `tags`: test-wide metric tags.
-   `discardResponseBodies`: reduce memory use when bodies are
    unnecessary.
-   `noConnectionReuse`: change HTTP connection reuse behavior.
-   `setupTimeout`, `teardownTimeout`: lifecycle time limits.
-   `maxRedirects`: redirect limit.
-   `batch`, `batchPerHost`: limits for batched requests.
-   `summaryTrendStats`: summary statistics to display.
-   `summaryTimeUnit`: summary time display unit.
-   `systemTags`: control automatically collected tags.
-   `dns`: DNS resolution behavior.
-   `tlsAuth`: client certificate authentication configuration.
-   `insecureSkipTLSVerify`: skip TLS certificate verification; avoid
    this in normal production-like tests.

See the full [Options
reference](https://grafana.com/docs/k6/latest/using-k6/k6-options/reference/).

------------------------------------------------------------------------

# 16. Test result outputs and analysis

## 16.1 Terminal summary

The terminal summary provides an overview of:

-   Checks.
-   Thresholds.
-   HTTP metrics.
-   VUs.
-   Iterations.
-   Data sent and received.

Example interpretation:

``` text
http_req_duration:
  avg=120ms
  p(95)=280ms

http_req_failed:
  0.5%

iterations:
  12000
```

Do not judge the test using one number. Compare throughput, latency
percentiles, errors, dropped iterations, and resource utilization
together.

## 16.2 JSON output

``` bash
k6 run --out json=results.json test.js
```

This emits time-series metric samples in JSON. It is useful for custom
analysis and pipelines.

## 16.3 Summary export

``` bash
k6 run --summary-export=summary.json test.js
```

This exports an end-of-test summary. For custom summary formats, use
`handleSummary()`.

## 16.4 `handleSummary()`

``` javascript
export function handleSummary(data) {
  return {
    stdout: JSON.stringify(data, null, 2),
    'artifacts/summary.json': JSON.stringify(data, null, 2),
  };
}
```

Ensure the destination directory exists if your environment requires it.

## 16.5 Prometheus and Grafana

For long-running analysis and dashboards, send k6 metrics to a supported
time-series backend. k6 supports multiple output paths, including
Prometheus remote write through the appropriate output configuration and
other supported integrations.

A typical observability path is:

``` text
k6 load generator
       |
       v
k6 metrics output
       |
       v
Prometheus-compatible backend
       |
       v
Grafana dashboards
```

The exact output flags and configuration depend on the output extension
or built-in integration and the versions in use. Do not assume that a
normal Prometheus server automatically scrapes every local k6 process.

## 16.6 What to correlate

While a test runs, observe the target system:

-   CPU utilization and throttling.
-   Memory and garbage collection.
-   Network throughput and errors.
-   Database connection pool usage.
-   Database query latency and locks.
-   Queue depth and consumer lag.
-   Pod restarts and OOM kills.
-   Kubernetes throttling, pending pods, and node pressure.
-   Application logs and distributed traces.

A load test tells you what the client experienced. Server-side telemetry
helps explain why.

------------------------------------------------------------------------

# 17. Browser performance testing

k6 has a browser module for browser-level testing and frontend
performance measurements.

Import:

``` javascript
import { browser } from 'k6/browser';
```

A simplified browser scenario:

``` javascript
import { browser } from 'k6/browser';
import { check } from 'k6';

export const options = {
  scenarios: {
    browser_test: {
      executor: 'constant-vus',
      vus: 1,
      duration: '30s',
      options: {
        browser: {
          type: 'chromium',
        },
      },
    },
  },
};

export default async function () {
  const page = await browser.newPage();

  try {
    await page.goto('https://example.test');

    check(page, {
      'page title is present': async (p) =>
        (await p.title()).length > 0,
    });
  } finally {
    await page.close();
  }
}
```

Browser APIs are asynchronous, unlike many protocol-level k6 APIs.
Follow the current browser module documentation for supported methods
and configuration.

Use browser tests for:

-   Page navigation.
-   Frontend rendering.
-   User interaction.
-   Web Vitals and browser performance.
-   Detecting slow client-side behavior.

**Do not use browser VUs as a replacement for high-volume protocol-level
load generation.** Browser instances are resource-intensive. A common
strategy is to use many lightweight HTTP VUs and a small number of
browser VUs.

------------------------------------------------------------------------

# 18. Other protocols and extensions

k6 is extensible. Protocol support may be built in, experimental, or
provided by extensions.

## 18.1 WebSockets

The built-in `k6/ws` module supports WebSocket testing.

``` javascript
import ws from 'k6/ws';
import { check } from 'k6';

export default function () {
  const response = ws.connect('ws://example.test/socket', {}, function (socket) {
    socket.on('open', function () {
      socket.send('hello');
    });

    socket.on('message', function (message) {
      check(message, {
        'received a message': (m) => m.length > 0,
      });
    });

    socket.setTimeout(function () {
      socket.close();
    }, 1000);
  });

  check(response, {
    'WebSocket connection established': (r) => r && r.status === 101,
  });
}
```

This is a basic pattern. Production tests should include realistic
message flows, connection duration, reconnect behavior, and server-side
message validation.

## 18.2 gRPC

k6 provides a gRPC module for testing gRPC services. It supports loading
service definitions and making RPC calls. See the official gRPC
documentation for the current API and examples.

## 18.3 Browser, TCP, DNS, and other capabilities

The built-in modules and extensions cover different protocols and use
cases. Check whether a feature is stable, experimental, or
extension-provided before building a critical test around it.

## 18.4 Extensions

Extensions add capabilities beyond the standard k6 distribution. Many
are built with the xk6 ecosystem.

Typical extension use cases include:

-   Additional protocols.
-   Custom output backends.
-   Specialized infrastructure testing.
-   Chaos and fault-injection workflows.

An extension-built binary may be required. A standard `grafana/k6` image
does not automatically include every community extension.

------------------------------------------------------------------------

# 19. Running k6 with Docker and Kubernetes

## 19.1 Run k6 from Docker

``` bash
docker run --rm \
  -v "$PWD:/scripts" \
  grafana/k6 run /scripts/test.js
```

## 19.2 Run k6 inside a Kubernetes cluster

A simple Kubernetes Job can run a test script from a ConfigMap.

First create a ConfigMap:

``` bash
kubectl create configmap k6-test \
  --from-file=test.js=./test.js \
  -n workloads
```

Example Job:

``` yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: k6-smoke-test
  namespace: workloads
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: k6
          image: grafana/k6:latest
          command: ["k6", "run", "/scripts/test.js"]
          volumeMounts:
            - name: test-script
              mountPath: /scripts
              readOnly: true
          resources:
            requests:
              cpu: "250m"
              memory: "256Mi"
            limits:
              cpu: "1"
              memory: "1Gi"
      volumes:
        - name: test-script
          configMap:
            name: k6-test
```

For reproducible workloads, pin the image to a tested version rather
than using `latest`.

Apply and inspect:

``` bash
kubectl apply -f k6-job.yaml
kubectl get jobs -n workloads
kubectl get pods -n workloads
kubectl logs job/k6-smoke-test -n workloads
```

Delete the test resources when finished:

``` bash
kubectl delete job k6-smoke-test -n workloads
kubectl delete configmap k6-test -n workloads
```

## 19.3 Test a Kubernetes Service directly

A Kubernetes Service can be addressed using cluster DNS:

``` text
http://SERVICE_NAME.NAMESPACE.svc.cluster.local:PORT
```

For example:

``` javascript
const BASE_URL =
  __ENV.BASE_URL ||
  'http://my-api.workloads.svc.cluster.local:8080';
```

The actual service name, namespace, and port must match your cluster.

## 19.4 Test through ingress

You can also target the externally reachable hostname:

``` bash
k6 run -e BASE_URL=https://app.example.test test.js
```

This tests more of the path, potentially including DNS, TLS, ingress,
load balancers, gateways, and the application.

## 19.5 In-cluster versus external load generators

**In-cluster load generator:**

-   Tests service-to-service paths and cluster networking.
-   Avoids some external network variability.
-   Can compete with the application for node resources.
-   May not test the public ingress path.

**External load generator:**

-   Better represents traffic entering from outside the cluster.
-   Exercises DNS, TLS, ingress, and external network paths.
-   Adds internet and client-network variability.
-   Can create egress costs or be limited by the generator's own
    bandwidth.

For meaningful results, record where the generator runs and what network
path it exercises.

## 19.6 Kubernetes safety

-   Do not run uncontrolled stress tests against production.
-   Set resource requests and limits for the generator.
-   Monitor the load-generator pod itself.
-   Start with low traffic and increase gradually.
-   Use dedicated test data and accounts.
-   Agree on a maximum rate and stop condition.
-   Avoid testing third-party services without authorization.
-   Watch for cluster autoscaling, node pressure, and noisy-neighbor
    effects.

## 19.7 Distributed testing

A single k6 process has finite CPU, memory, network, and VU capacity.
Large tests may need multiple load generators.

Do not simply start several identical full-load scripts and assume the
intended total rate is preserved. Partition execution correctly or use a
supported distributed/cloud execution approach. Check how VUs,
iterations, arrival rates, and thresholds are distributed across
instances.

------------------------------------------------------------------------

# 20. CI/CD automation

Performance tests can run as part of a delivery pipeline.

A practical pipeline:

``` text
Commit / Pull Request
        |
        v
Build application
        |
        v
Deploy to test environment
        |
        v
Run smoke test
        |
        v
Run load test
        |
        v
Evaluate thresholds
        |
   +----+----+
   |         |
 Pass      Fail
   |         |
   v         v
Continue   Fail pipeline
```

## 20.1 GitHub Actions example

``` yaml
name: k6 performance test

on:
  workflow_dispatch:
  pull_request:

jobs:
  load-test:
    runs-on: ubuntu-latest

    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Run k6
        uses: grafana/setup-k6-action@v1
        with:
          version: latest

      - name: Execute test
        env:
          BASE_URL: ${{ vars.TEST_BASE_URL }}
        run: k6 run tests/api-load.js
```

Pin action and k6 versions according to your organization's dependency
policy. Configure the environment URL and credentials through
appropriate repository/environment variables and secrets.

## 20.2 Let thresholds gate the pipeline

A failed threshold causes k6 to exit non-zero, allowing the CI job to
fail.

``` javascript
export const options = {
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};
```

## 20.3 Recommended pipeline stages

1.  **Smoke:** one VU, short duration.
2.  **API regression:** small repeatable workload.
3.  **Load:** representative workload against a controlled environment.
4.  **Scheduled soak:** longer-running test outside every pull request.
5.  **Capacity test:** deliberate, approved test to find system limits.

Do not put a very large stress test on every pull request. It can make
CI slow, expensive, and unstable.

------------------------------------------------------------------------

# 21. Advanced performance-testing practices

## 21.1 Establish a baseline

Before changing infrastructure or application code, record a baseline:

-   Test script and commit.
-   k6 version.
-   Target environment.
-   VU count or arrival rate.
-   Test duration.
-   Request mix.
-   p(50), p(90), p(95), p(99).
-   Error rate.
-   Throughput.
-   Dropped iterations.
-   Application and infrastructure resource usage.

Repeat tests under comparable conditions.

## 21.2 Model realistic traffic

A useful workload models:

-   The distribution of endpoints.
-   Read/write ratios.
-   Authentication patterns.
-   User think time.
-   Payload sizes.
-   Cache hit/miss behavior.
-   Session behavior.
-   Request dependencies.
-   Expected traffic patterns.

A test that sends one health request repeatedly may measure the health
endpoint, but it does not prove that a complete application workflow
scales.

## 21.3 Avoid coordinated omission

A closed workload can issue fewer requests when the target slows down
because VUs are busy waiting for responses. This can hide the impact of
latency on the offered workload.

Arrival-rate executors help model independently scheduled work, but they
require enough VUs to sustain the target rate. Watch for
`dropped_iterations`.

## 21.4 Separate generator saturation from target saturation

A load generator can become the bottleneck.

Monitor:

-   CPU usage of k6.
-   Memory consumption.
-   Network bandwidth.
-   VU allocation.
-   Dropped iterations.
-   Container throttling.
-   File descriptors and connection limits.

If the generator cannot produce the intended load, you cannot
confidently attribute the observed throughput ceiling to the
application.

## 21.5 Test one variable at a time

When comparing configurations, keep the following stable:

-   Script.
-   Dataset.
-   Workload profile.
-   Test duration.
-   Environment.
-   Generator resources.
-   Network path.

Change one major factor at a time, such as replica count or CPU limit.

## 21.6 Capacity testing

Increase load in controlled steps and record where:

-   Latency starts increasing sharply.
-   Error rate breaches the SLO.
-   Throughput stops increasing.
-   Queue depth grows continuously.
-   CPU or memory reaches a limit.
-   Autoscaling cannot keep up.

The maximum sustainable capacity is not necessarily the point at which
the application crashes. It is the highest workload that still satisfies
the agreed SLOs.

## 21.7 Test cleanup

Load tests can create records, sessions, queue messages, and background
jobs. Plan cleanup and data retention before executing the test.

## 21.8 Security and authorization

Only test systems you own or have explicit permission to test. Set a
scope, traffic ceiling, duration, contact person, and stop condition. Do
not attempt to bypass rate limits or access controls.

------------------------------------------------------------------------

# 22. Troubleshooting

## 22.1 Connection refused

Possible causes:

-   Service is not listening on the target port.
-   Incorrect hostname or port.
-   Container/Pod is not running.
-   Service has no ready endpoints.
-   Network policy blocks traffic.
-   Target is bound to loopback rather than the expected interface.

Useful commands:

``` bash
kubectl get pods,svc,endpoints -n workloads
kubectl describe svc SERVICE_NAME -n workloads
kubectl logs POD_NAME -n workloads
```

From a test pod, verify DNS and connectivity using suitable diagnostic
tools.

## 22.2 DNS resolution errors

Check:

-   Service name.
-   Namespace.
-   Cluster DNS health.
-   Whether the load generator is inside the cluster.
-   Whether the hostname is externally resolvable from the generator.

## 22.3 TLS errors

Check certificate validity, hostname/SAN matching, trust chain, and
system time. Do not make `insecureSkipTLSVerify` a permanent workaround.

## 22.4 High response times

Inspect:

-   `http_req_waiting`.
-   `http_req_connecting`.
-   `http_req_tls_handshaking`.
-   `http_req_receiving`.
-   Application traces and logs.
-   Database latency.
-   CPU throttling and memory pressure.

## 22.5 Dropped iterations

For arrival-rate executors, inspect whether:

-   `preAllocatedVUs` is too low.
-   `maxVUs` is too low.
-   Iterations take longer than expected.
-   The load generator is CPU- or memory-constrained.

Do not interpret dropped iterations as an application error without
investigating the generator.

## 22.6 Checks fail but the test exits successfully

This is expected when only checks fail and no threshold fails. Add
thresholds to the `checks` metric if check pass rate should gate the
test:

``` javascript
export const options = {
  thresholds: {
    checks: ['rate>0.99'],
  },
};
```

## 22.7 Test results vary between runs

Possible causes:

-   Shared environment activity.
-   Warm versus cold caches.
-   Autoscaling.
-   Database background tasks.
-   Different data distributions.
-   Load-generator contention.
-   Network variability.
-   Different application versions.

Run repeatable tests and compare distributions, not just a single
average.

------------------------------------------------------------------------

# 23. A practical k6 project structure

A maintainable project can look like:

``` text
k6-tests/
├── README.md
├── config/
│   └── thresholds.js
├── data/
│   └── users.json
├── lib/
│   ├── client.js
│   ├── checks.js
│   └── helpers.js
├── tests/
│   ├── smoke.js
│   ├── api-load.js
│   ├── stress.js
│   ├── spike.js
│   └── soak.js
├── output/
└── package.json
```

`config/thresholds.js`:

``` javascript
export const defaultThresholds = {
  http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<500', 'p(99)<1000'],
};
```

`lib/client.js`:

``` javascript
import http from 'k6/http';

const BASE_URL = __ENV.BASE_URL;

if (!BASE_URL) {
  throw new Error('BASE_URL is required');
}

export function get(path, tags = {}) {
  return http.get(`${BASE_URL}${path}`, {
    headers: {
      Accept: 'application/json',
    },
    tags,
  });
}
```

`lib/checks.js`:

``` javascript
import { check } from 'k6';

export function checkStatus(response, expected = 200) {
  return check(response, {
    [`status is ${expected}`]: (r) => r.status === expected,
  });
}
```

`tests/smoke.js`:

``` javascript
import { get } from '../lib/client.js';
import { checkStatus } from '../lib/checks.js';

export const options = {
  vus: 1,
  iterations: 1,
};

export default function () {
  const response = get('/health', { endpoint: 'health' });
  checkStatus(response);
}
```

Run:

``` bash
k6 run -e BASE_URL=https://staging.example.test tests/smoke.js
```

For a real project, keep test data, configuration, credentials, and
generated results separate. Do not commit secret values or large result
artifacts.

------------------------------------------------------------------------

# 24. End-to-end example: API load test

This example combines options, scenarios, requests, checks, metrics,
thresholds, and environment variables.

Save as `tests/api-load.js`:

``` javascript
import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'https://test.k6.io';

const successfulHealthChecks = new Counter('successful_health_checks');
const endpointDuration = new Trend('endpoint_duration');

export const options = {
  scenarios: {
    api_users: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '30s', target: 5 },
        { duration: '1m', target: 20 },
        { duration: '30s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },

  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: [
      'p(95)<500',
      'p(99)<1000',
    ],
    checks: ['rate>0.99'],
    endpoint_duration: ['p(95)<500'],
  },
};

export default function () {
  group('health endpoint', function () {
    const response = http.get(`${BASE_URL}/`, {
      tags: {
        endpoint: 'home',
      },
    });

    const passed = check(response, {
      'response is successful': (r) => r.status >= 200 && r.status < 300,
      'response body exists': (r) => r.body && r.body.length > 0,
    });

    if (passed) {
      successfulHealthChecks.add(1);
    }

    endpointDuration.add(response.timings.duration);
  });

  sleep(1);
}
```

Run:

``` bash
k6 run -e BASE_URL=https://your-test-target.example tests/api-load.js
```

**Before using this example:** Confirm that the target's `/` route is
the correct endpoint and that the thresholds match your actual service
requirements.

------------------------------------------------------------------------

# 25. End-to-end example: Kubernetes service test

This example is designed for an in-cluster k6 Job that tests a service
in the `workloads` namespace.

Save as `kubernetes-service.js`:

``` javascript
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL =
  __ENV.BASE_URL ||
  'http://my-api.workloads.svc.cluster.local:8080';

export const options = {
  scenarios: {
    service_load: {
      executor: 'constant-arrival-rate',
      rate: 10,
      timeUnit: '1s',
      duration: '2m',
      preAllocatedVUs: 10,
      maxVUs: 30,
    },
  },

  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
    checks: ['rate>0.99'],
  },
};

export default function () {
  const response = http.get(`${BASE_URL}/health`, {
    tags: {
      service: 'my-api',
      endpoint: 'health',
    },
    timeout: '5s',
  });

  check(response, {
    'health status is 200': (r) => r.status === 200,
    'health response is not empty': (r) => r.body && r.body.length > 0,
  });

  // No sleep is needed for an arrival-rate executor.
}
```

Run in Kubernetes by mounting the script through a ConfigMap and
creating a Job as shown in Section 19.

## 25.1 What to monitor during the test

``` bash
kubectl get pods -n workloads -w
kubectl top pods -n workloads
kubectl top nodes
kubectl get hpa -n workloads
kubectl get events -n workloads --sort-by=.lastTimestamp
```

Also inspect:

-   Application CPU and memory.
-   Pod restarts.
-   CPU throttling.
-   HPA desired versus current replicas.
-   Ingress or service-mesh latency.
-   Database connection usage.
-   Prometheus application metrics.
-   Logs for 429, 5xx, timeout, and connection errors.

## 25.2 Important interpretation

The example generates ten **iterations per second**, not necessarily ten
HTTP requests per second in every possible script. This particular
iteration makes one HTTP request, so the intended request-start rate is
approximately ten per second if the generator can sustain it.

If the iteration later contains five HTTP requests, the request rate can
be approximately five times the iteration rate.

------------------------------------------------------------------------

# 26. Function and module reference

This section is a practical index of the most important built-in APIs.
It is not a substitute for the complete versioned API reference; k6 adds
and evolves APIs, and experimental modules can change.

## 26.1 `k6/http`

Import:

``` javascript
import http from 'k6/http';
```

  -------------------------------------------------------------------------------
  Function / property                         Purpose
  ------------------------------------------- -----------------------------------
  `http.get(url, params)`                     Send GET

  `http.post(url, body, params)`              Send POST

  `http.put(url, body, params)`               Send PUT

  `http.patch(url, body, params)`             Send PATCH

  `http.del(url, body, params)`               Send DELETE

  `http.head(url, params)`                    Send HEAD

  `http.options(url, body, params)`           Send OPTIONS

  `http.request(method, url, body, params)`   Send a generic HTTP request

  `http.batch(requests)`                      Send multiple HTTP requests
                                              concurrently

  `http.batch()`                              With no arguments, can be used
                                              according to the documented batch
                                              API behavior; normally pass
                                              requests

  `http.cookieJar()`                          Access the current VU's cookie jar

  `http.setResponseCallback(callback)`        Configure expected response
                                              classification

  `http.url`                                  URL helper for request
                                              naming/tagging where supported
  -------------------------------------------------------------------------------

### Response object

  Property        Purpose
  --------------- ----------------------------------
  `status`        HTTP status code
  `status_text`   Status text
  `body`          Response body
  `headers`       Response headers
  `cookies`       Response cookies
  `timings`       Request timing breakdown
  `url`           Response URL
  `error`         Error description when available
  `error_code`    k6 error code when available
  `proto`         HTTP protocol information

## 26.2 Core `k6` module

Import:

``` javascript
import {
  check,
  fail,
  group,
  sleep,
  randomSeed,
} from 'k6';
```

  -----------------------------------------------------------------------
  Function                            Purpose
  ----------------------------------- -----------------------------------
  `check(value, checks, tags)`        Evaluate and record checks; does
                                      not stop execution on failure

  `fail(error)`                       Abort the current VU iteration

  `group(name, callback)`             Organize operations into a named
                                      group

  `sleep(seconds)`                    Pause the current VU

  `randomSeed(integer)`               Seed pseudo-random number
                                      generation
  -----------------------------------------------------------------------

## 26.3 `k6/metrics`

Import:

``` javascript
import {
  Counter,
  Gauge,
  Rate,
  Trend,
} from 'k6/metrics';
```

  Class       Purpose                             Main method
  ----------- ----------------------------------- ---------------------
  `Counter`   Accumulated values                  `.add(value, tags)`
  `Gauge`     Latest/min/max style measurements   `.add(value, tags)`
  `Rate`      Fraction of non-zero values         `.add(value, tags)`
  `Trend`     Distribution of observations        `.add(value, tags)`

## 26.4 `k6/data`

``` javascript
import { SharedArray } from 'k6/data';
```

  -----------------------------------------------------------------------
  API                                 Purpose
  ----------------------------------- -----------------------------------
  `SharedArray(name, callback)`       Efficiently share read-only test
                                      data between VUs

  -----------------------------------------------------------------------

## 26.5 `k6/encoding`

``` javascript
import encoding from 'k6/encoding';
```

  Function                      Purpose
  ----------------------------- --------------------
  `encoding.b64encode(input)`   Base64 encode data
  `encoding.b64decode(input)`   Base64 decode data

Check the exact signature and supported encoding options in the current
API reference.

## 26.6 `k6/crypto`

``` javascript
import crypto from 'k6/crypto';
```

  Function                                                 Purpose
  -------------------------------------------------------- ----------------
  `crypto.md5(data, outputEncoding)`                       MD5 digest
  `crypto.sha256(data, outputEncoding)`                    SHA-256 digest
  `crypto.sha384(data, outputEncoding)`                    SHA-384 digest
  `crypto.sha512(data, outputEncoding)`                    SHA-512 digest
  `crypto.hmac(algorithm, secret, data, outputEncoding)`   HMAC digest

Use modern cryptographic algorithms for security-sensitive workflows. A
digest in a load test is not a replacement for a secure authentication
design.

## 26.7 `k6/execution`

``` javascript
import exec from 'k6/execution';
```

The execution module exposes information about the current test,
scenario, VU, and instance.

Useful context includes:

-   `exec.vu`: current VU information.
-   `exec.scenario`: current scenario information.
-   `exec.test`: test execution information.
-   `exec.instance`: instance-level information.

Exact properties and methods should be checked in the current API
reference. Use execution metadata when you need to identify a VU,
iteration, or scenario; do not use it as a substitute for a real shared
datastore.

## 26.8 `k6/ws`

``` javascript
import ws from 'k6/ws';
```

  -------------------------------------------------------------------------
  Function                              Purpose
  ------------------------------------- -----------------------------------
  `ws.connect(url, params, callback)`   Establish a WebSocket connection
                                        and run socket logic

  -------------------------------------------------------------------------

Socket objects expose event handlers and methods such as `on`, `send`,
`close`, and timer-related functionality. See the WebSocket API
reference for the complete supported surface.

## 26.9 `k6/browser`

``` javascript
import { browser } from 'k6/browser';
```

Browser-level APIs include:

  API                        Purpose
  -------------------------- --------------------------
  `browser.newPage()`        Create a browser page
  `browser.newContext()`     Create a browser context
  `page.goto(url)`           Navigate to a URL
  `page.locator(selector)`   Find page elements
  `page.click()`             Click an element
  `page.fill()`              Fill an input
  `page.textContent()`       Read text content
  `page.title()`             Read page title
  `page.close()`             Close the page

The browser API is asynchronous and has many more methods than this
quick list. Refer to the browser API reference for current signatures.

## 26.10 `k6/experimental`

Experimental modules may be stable enough for some use cases but can
change or be promoted into core modules. Examples documented by k6
include experimental HTTP helpers, filesystem and CSV functionality, and
stream APIs. Check the current version's documentation before adopting
them in long-lived tests.

## 26.11 JavaScript global functions

These are JavaScript language features rather than k6-specific APIs:

  Function / object    Purpose
  -------------------- -----------------------------------------
  `JSON.stringify()`   Convert a JavaScript value to JSON text
  `JSON.parse()`       Parse JSON text
  `Date.now()`         Current timestamp in milliseconds
  `new Date()`         Date/time object
  `Math.random()`      Pseudo-random number
  `Math.floor()`       Round down
  `String()`           Convert to string
  `Number()`           Convert to number
  `parseInt()`         Parse an integer
  `parseFloat()`       Parse a floating-point number
  `console.log()`      Log a message
  `__ENV`              Read k6 environment variables
  `__VU`               Current VU number
  `__ITER`             Current iteration number for the VU

Do not assume Node.js globals or Node packages are available.

------------------------------------------------------------------------

# 27. Learning path and checklist

## 27.1 Recommended learning sequence

### Stage 1 --- Fundamentals

-   [ ] Install k6.
-   [ ] Run a one-VU smoke test.
-   [ ] Understand VUs and iterations.
-   [ ] Write GET and POST requests.
-   [ ] Inspect response status, headers, body, and timings.

### Stage 2 --- Test correctness

-   [ ] Add checks.
-   [ ] Add thresholds.
-   [ ] Understand built-in metrics.
-   [ ] Export a JSON result.
-   [ ] Use environment variables.

### Stage 3 --- Workload design

-   [ ] Use constant VUs.
-   [ ] Use ramping VUs.
-   [ ] Use constant arrival rate.
-   [ ] Use ramping arrival rate.
-   [ ] Build multiple scenarios.
-   [ ] Model realistic user journeys.

### Stage 4 --- Reusable test engineering

-   [ ] Split scripts into modules.
-   [ ] Load test data from files.
-   [ ] Use SharedArray for large read-only data.
-   [ ] Add authentication.
-   [ ] Add custom metrics.
-   [ ] Use tags and groups.

### Stage 5 --- Platform integration

-   [ ] Run k6 in Docker.
-   [ ] Run k6 as a Kubernetes Job.
-   [ ] Monitor the generator and target.
-   [ ] Send results to a metrics backend.
-   [ ] Integrate thresholds into CI/CD.

### Stage 6 --- Advanced testing

-   [ ] Run a stress test.
-   [ ] Run a spike test.
-   [ ] Run a soak test.
-   [ ] Find a sustainable capacity limit.
-   [ ] Compare performance across deployments.
-   [ ] Test browser behavior where appropriate.
-   [ ] Explore protocol extensions when needed.

## 27.2 Practical exercises

1.  Test a health endpoint with one VU.
2.  Increase to ten VUs and compare p(95).
3.  Add a threshold that fails when p(95) exceeds your target.
4.  Test a POST endpoint with a JSON body.
5.  Add a bearer token from an environment variable.
6.  Load users from a JSON file.
7.  Create a ramping-VU stress test.
8.  Create a constant-arrival-rate test.
9.  Add a custom Counter and Trend.
10. Run the test as a Kubernetes Job.
11. Compare in-cluster and external test results.
12. Correlate k6 latency with pod CPU, memory, restarts, and application
    metrics.

## 27.3 Before every serious test

-   [ ] Do I own or have permission to test the target?
-   [ ] Is the target environment correct?
-   [ ] Is the traffic profile realistic?
-   [ ] Is the maximum load agreed?
-   [ ] Are the thresholds meaningful?
-   [ ] Is the generator sufficiently provisioned?
-   [ ] Is monitoring enabled?
-   [ ] Is there a stop condition?
-   [ ] Are test accounts and test data safe?
-   [ ] Is cleanup planned?
-   [ ] Have I recorded the k6 version and test revision?

------------------------------------------------------------------------

# 28. Official documentation and further reading

Use the official documentation as the source of truth for exact APIs,
version changes, installation steps, and configuration.

1.  **k6 documentation home**\
    https://grafana.com/docs/k6/latest/

2.  **Getting started**\
    https://grafana.com/docs/k6/latest/get-started/

3.  **Using k6**\
    https://grafana.com/docs/k6/latest/using-k6/

4.  **JavaScript API reference**\
    https://grafana.com/docs/k6/latest/javascript-api/

5.  **HTTP requests**\
    https://grafana.com/docs/k6/latest/using-k6/http-requests/

6.  **Metrics**\
    https://grafana.com/docs/k6/latest/using-k6/metrics/

7.  **Checks**\
    https://grafana.com/docs/k6/latest/using-k6/checks/

8.  **Thresholds**\
    https://grafana.com/docs/k6/latest/using-k6/thresholds/

9.  **Scenarios**\
    https://grafana.com/docs/k6/latest/using-k6/scenarios/

10. **Executors**\
    https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/

11. **Options reference**\
    https://grafana.com/docs/k6/latest/using-k6/k6-options/reference/

12. **Test lifecycle**\
    https://grafana.com/docs/k6/latest/using-k6/test-lifecycle/

13. **Tags and groups**\
    https://grafana.com/docs/k6/latest/using-k6/tags-and-groups/

14. **Environment variables**\
    https://grafana.com/docs/k6/latest/using-k6/environment-variables/

15. **Browser testing**\
    https://grafana.com/docs/k6/latest/using-k6-browser/

16. **WebSocket testing**\
    https://grafana.com/docs/k6/latest/using-k6/protocols/websockets/

17. **gRPC testing**\
    https://grafana.com/docs/k6/latest/using-k6/protocols/grpc/

18. **Extensions**\
    https://grafana.com/docs/k6/latest/extensions/

19. **Results output**\
    https://grafana.com/docs/k6/latest/results-output/

20. **Grafana Cloud k6**\
    https://grafana.com/docs/grafana-cloud/testing/k6/

21. **k6 GitHub repository**\
    https://github.com/grafana/k6

------------------------------------------------------------------------

## Final recommendations

To become proficient with k6, focus on more than increasing VU counts.
The important skill is designing a workload that represents real
traffic, measuring the right metrics, and understanding what the results
say about the application.

A good performance test answers four questions:

1.  **What workload did I generate?** --- VUs, arrival rate, request
    mix, duration.
2.  **What did users experience?** --- latency percentiles, errors,
    throughput.
3.  **What happened inside the system?** --- CPU, memory, database,
    queues, networking, and application behavior.
4.  **Did the system meet its objectives?** --- checks, thresholds,
    SLOs, and capacity.

Start with smoke tests, establish a baseline, increase load
methodically, and correlate client-side results with server-side
telemetry. That is the foundation of reliable performance engineering.
