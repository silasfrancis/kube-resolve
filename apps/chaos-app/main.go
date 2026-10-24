// chaos-app: a small HTTP service that can be told to misbehave.
// It is the target for kube-resolve's failure scenarios and k6 load tests.
// Standard library only, so there is nothing to download at build time.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Total size /fill may write in DATA_DIR.
const maxFillMB = 400

// Set at build time: -ldflags "-X main.version=1.0.0 -X main.faulty=true"
var (
	version = "dev"
	faulty  = "false"
)

// ---------- server ----------

type server struct {
	version string
	faulty  bool
	dataDir string
	log     *slog.Logger
	exit    func(int)
	met     *metrics

	mu          sync.Mutex
	errorRate   float64 // fraction of /error calls that return 500
	slowMS      int     // default delay for /slow
	leaked      [][]byte
	leakedBytes int
}

func (s *server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.index)
	mux.HandleFunc("/livez", s.livez)     // liveness: always ok while the process runs
	mux.HandleFunc("/healthz", s.healthz) // readiness: the faulty build fails this
	mux.HandleFunc("/work", s.work)
	mux.HandleFunc("/leak", s.leak)
	mux.HandleFunc("/error", s.errorHandler)
	mux.HandleFunc("/slow", s.slow)
	mux.HandleFunc("/crash", s.crash)
	mux.HandleFunc("GET /config", s.getConfig)
	mux.HandleFunc("POST /config", s.setConfig)
	mux.HandleFunc("POST /fill", s.fill)
	mux.HandleFunc("DELETE /fill", s.clearFill)
	mux.HandleFunc("GET /metrics", s.metricsHandler)
	return s.instrument(mux)
}

func (s *server) index(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"app": "chaos-app", "version": s.version, "faulty": s.faulty})
}

func (s *server) livez(w http.ResponseWriter, r *http.Request) { fmt.Fprintln(w, "ok") }

func (s *server) healthz(w http.ResponseWriter, r *http.Request) {
	if s.faulty {
		s.log.Error("readiness check failed", "reason", "required upstream config missing: UPSTREAM_URL is not set")
		http.Error(w, "not ready", http.StatusServiceUnavailable)
		return
	}
	fmt.Fprintln(w, "ok")
}

// /work?ms=200 burns one CPU core for the given time.
func (s *server) work(w http.ResponseWriter, r *http.Request) {
	ms := intParam(r, "ms", 200, 1, 10000)
	deadline := time.Now().Add(time.Duration(ms) * time.Millisecond)
	sum := sha256.Sum256([]byte("chaos"))
	for time.Now().Before(deadline) && r.Context().Err() == nil {
		for i := 0; i < 1000; i++ {
			sum = sha256.Sum256(sum[:])
		}
	}
	writeJSON(w, 200, map[string]any{"burned_ms": ms})
}

// /leak?mb=10 allocates memory and never frees it. Repeat calls until the container is OOMKilled.
func (s *server) leak(w http.ResponseWriter, r *http.Request) {
	mb := intParam(r, "mb", 10, 1, 512)
	b := make([]byte, mb<<20)
	for i := 0; i < len(b); i += 4096 { // touch every page so it counts as resident memory
		b[i] = 1
	}
	s.mu.Lock()
	s.leaked = append(s.leaked, b)
	s.leakedBytes += len(b)
	total := s.leakedBytes
	s.mu.Unlock()
	s.log.Warn("memory leaked", "added_mb", mb, "total_mb", total>>20)
	writeJSON(w, 200, map[string]any{"leaked_mb_total": total >> 20})
}

// /error returns 500 for a fraction of calls. ?rate=0.5 overrides the configured rate for this call.
func (s *server) errorHandler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	rate := s.errorRate
	s.mu.Unlock()
	if v := r.URL.Query().Get("rate"); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil && f >= 0 && f <= 1 {
			rate = f
		}
	}
	if rand.Float64() < rate {
		writeJSON(w, 500, map[string]any{"error": "injected failure"})
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true})
}

// /slow?ms=500 delays the response. Without ?ms it uses the configured slow_ms.
func (s *server) slow(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	ms := s.slowMS
	s.mu.Unlock()
	ms = intParam(r, "ms", ms, 0, 60000)
	select {
	case <-time.After(time.Duration(ms) * time.Millisecond):
	case <-r.Context().Done():
	}
	writeJSON(w, 200, map[string]any{"delayed_ms": ms})
}

// /crash exits the process with code 1 shortly after replying.
func (s *server) crash(w http.ResponseWriter, r *http.Request) {
	s.log.Error("crash requested, exiting with code 1")
	writeJSON(w, 200, map[string]any{"crashing": true})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	go func() {
		time.Sleep(100 * time.Millisecond)
		s.exit(1)
	}()
}

func (s *server) getConfig(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	writeJSON(w, 200, map[string]any{"error_rate": s.errorRate, "slow_ms": s.slowMS})
}

// POST /config?error_rate=0.3&slow_ms=500 changes behaviour at runtime, so k6 runs need no redeploy.
func (s *server) setConfig(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	s.mu.Lock()
	defer s.mu.Unlock()
	if v := q.Get("error_rate"); v != "" {
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || f < 0 || f > 1 {
			http.Error(w, "error_rate must be between 0 and 1", http.StatusBadRequest)
			return
		}
		s.errorRate = f
	}
	if v := q.Get("slow_ms"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 || n > 60000 {
			http.Error(w, "slow_ms must be between 0 and 60000", http.StatusBadRequest)
			return
		}
		s.slowMS = n
	}
	s.log.Info("config changed", "error_rate", s.errorRate, "slow_ms", s.slowMS)
	writeJSON(w, 200, map[string]any{"error_rate": s.errorRate, "slow_ms": s.slowMS})
}

// POST /fill?mb=50 writes a file of that size into DATA_DIR. Capped (maxFillMB total) because on kind a
// PVC is just a host directory with no size limit, so an uncapped fill would eat the VM's disk.
func (s *server) fill(w http.ResponseWriter, r *http.Request) {
	if s.dataDir == "" {
		http.Error(w, "DATA_DIR is not set", http.StatusBadRequest)
		return
	}
	mb := intParam(r, "mb", 50, 1, 200)
	existing, _ := filepath.Glob(filepath.Join(s.dataDir, "fill-*.bin"))
	var usedMB int
	for _, f := range existing {
		if st, err := os.Stat(f); err == nil {
			usedMB += int(st.Size() >> 20)
		}
	}
	if usedMB+mb > maxFillMB {
		http.Error(w, fmt.Sprintf("fill cap reached: %d MB used, cap is %d MB", usedMB, maxFillMB), http.StatusBadRequest)
		return
	}
	path := filepath.Join(s.dataDir, fmt.Sprintf("fill-%d.bin", time.Now().UnixNano()))
	f, err := os.Create(path)
	if err != nil {
		s.log.Error("cannot create fill file", "error", err.Error())
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer f.Close()
	chunk := make([]byte, 1<<20)
	for i := 0; i < mb; i++ {
		if _, err := f.Write(chunk); err != nil {
			s.log.Error("write failed, volume is probably full", "error", err.Error(), "written_mb", i)
			http.Error(w, err.Error(), http.StatusInsufficientStorage)
			return
		}
	}
	s.log.Warn("volume filled", "added_mb", mb, "total_mb", usedMB+mb, "file", path)
	writeJSON(w, 200, map[string]any{"written_mb": mb, "total_mb": usedMB + mb, "file": path})
}

func (s *server) clearFill(w http.ResponseWriter, r *http.Request) {
	if s.dataDir == "" {
		http.Error(w, "DATA_DIR is not set", http.StatusBadRequest)
		return
	}
	files, _ := filepath.Glob(filepath.Join(s.dataDir, "fill-*.bin"))
	for _, f := range files {
		os.Remove(f)
	}
	writeJSON(w, 200, map[string]any{"removed_files": len(files)})
}

// ---------- logging and metrics middleware ----------

type statusRecorder struct {
	http.ResponseWriter
	code int
}

func (r *statusRecorder) WriteHeader(code int) {
	r.code = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

var knownPaths = map[string]bool{
	"/": true, "/livez": true, "/healthz": true, "/work": true, "/leak": true, "/error": true,
	"/slow": true, "/crash": true, "/config": true, "/fill": true, "/metrics": true,
}

func pathLabel(p string) string {
	if knownPaths[p] {
		return p
	}
	return "other" // keeps metric labels bounded
}

func (s *server) instrument(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, code: 200}
		next.ServeHTTP(rec, r)
		d := time.Since(start)
		path := pathLabel(r.URL.Path)
		s.met.observe(path, rec.code, d.Seconds())
		// Probes and scrapes are not logged unless they fail.
		if rec.code < 400 && (path == "/metrics" || path == "/livez" || path == "/healthz") {
			return
		}
		level := slog.LevelInfo
		if rec.code >= 500 {
			level = slog.LevelError
		} else if rec.code >= 400 {
			level = slog.LevelWarn
		}
		s.log.Log(r.Context(), level, "request",
			"method", r.Method, "path", r.URL.Path, "status", rec.code, "duration_ms", d.Milliseconds())
	})
}

// Prometheus text format written by hand, to avoid a dependency.
type metrics struct {
	mu       sync.Mutex
	requests map[reqKey]uint64
	hist     map[string]*histogram
}

type reqKey struct {
	path string
	code int
}

type histogram struct {
	counts []uint64 // per bucket, not cumulative; the last slot is +Inf
	sum    float64
	count  uint64
}

var bounds = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

func newMetrics() *metrics {
	return &metrics{requests: map[reqKey]uint64{}, hist: map[string]*histogram{}}
}

func (m *metrics) observe(path string, code int, seconds float64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests[reqKey{path, code}]++
	h := m.hist[path]
	if h == nil {
		h = &histogram{counts: make([]uint64, len(bounds)+1)}
		m.hist[path] = h
	}
	i := sort.SearchFloat64s(bounds, seconds) // first bound >= seconds
	h.counts[i]++
	h.sum += seconds
	h.count++
}

func (s *server) metricsHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	m := s.met
	m.mu.Lock()
	defer m.mu.Unlock()

	fmt.Fprintf(w, "# HELP chaosapp_info Build information.\n# TYPE chaosapp_info gauge\n")
	fmt.Fprintf(w, "chaosapp_info{version=%q,faulty=\"%t\"} 1\n", s.version, s.faulty)

	fmt.Fprintf(w, "# HELP chaosapp_http_requests_total HTTP requests by path and status code.\n# TYPE chaosapp_http_requests_total counter\n")
	keys := make([]reqKey, 0, len(m.requests))
	for k := range m.requests {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].path != keys[j].path {
			return keys[i].path < keys[j].path
		}
		return keys[i].code < keys[j].code
	})
	for _, k := range keys {
		fmt.Fprintf(w, "chaosapp_http_requests_total{path=%q,code=\"%d\"} %d\n", k.path, k.code, m.requests[k])
	}

	fmt.Fprintf(w, "# HELP chaosapp_http_request_duration_seconds Request duration.\n# TYPE chaosapp_http_request_duration_seconds histogram\n")
	paths := make([]string, 0, len(m.hist))
	for p := range m.hist {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	for _, p := range paths {
		h := m.hist[p]
		var cum uint64
		for i, b := range bounds {
			cum += h.counts[i]
			fmt.Fprintf(w, "chaosapp_http_request_duration_seconds_bucket{path=%q,le=\"%g\"} %d\n", p, b, cum)
		}
		cum += h.counts[len(bounds)]
		fmt.Fprintf(w, "chaosapp_http_request_duration_seconds_bucket{path=%q,le=\"+Inf\"} %d\n", p, cum)
		fmt.Fprintf(w, "chaosapp_http_request_duration_seconds_sum{path=%q} %g\n", p, h.sum)
		fmt.Fprintf(w, "chaosapp_http_request_duration_seconds_count{path=%q} %d\n", p, h.count)
	}

	s.mu.Lock()
	leaked, rate, slowMS := s.leakedBytes, s.errorRate, s.slowMS
	s.mu.Unlock()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	fmt.Fprintf(w, "# HELP chaosapp_leaked_bytes Memory deliberately leaked through /leak.\n# TYPE chaosapp_leaked_bytes gauge\nchaosapp_leaked_bytes %d\n", leaked)
	fmt.Fprintf(w, "# HELP chaosapp_config_error_rate Configured /error failure rate.\n# TYPE chaosapp_config_error_rate gauge\nchaosapp_config_error_rate %g\n", rate)
	fmt.Fprintf(w, "# HELP chaosapp_config_slow_ms Configured /slow delay.\n# TYPE chaosapp_config_slow_ms gauge\nchaosapp_config_slow_ms %d\n", slowMS)
	fmt.Fprintf(w, "# HELP go_goroutines Number of goroutines.\n# TYPE go_goroutines gauge\ngo_goroutines %d\n", runtime.NumGoroutine())
	fmt.Fprintf(w, "# HELP go_memstats_alloc_bytes Heap bytes in use.\n# TYPE go_memstats_alloc_bytes gauge\ngo_memstats_alloc_bytes %d\n", ms.Alloc)
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func intParam(r *http.Request, name string, def, min, max int) int {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < min {
		return def
	}
	if n > max {
		return max
	}
	return n
}

func envString(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envFloat(key string, def float64, log *slog.Logger) float64 {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f < 0 || f > 1 {
		log.Warn("invalid env value, using default", "key", key, "value", v)
		return def
	}
	return f
}

func envInt(key string, def int, log *slog.Logger) int {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		log.Warn("invalid env value, using default", "key", key, "value", v)
		return def
	}
	return n
}

func newServer(log *slog.Logger, ver string, isFaulty bool, errorRate float64, slowMS int, dataDir string) *server {
	return &server{
		version: ver, faulty: isFaulty, dataDir: dataDir, log: log,
		exit: os.Exit, met: newMetrics(), errorRate: errorRate, slowMS: slowMS,
	}
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil)).With("app", "chaos-app", "version", version)
	isFaulty := strings.EqualFold(faulty, "true")

	s := newServer(logger, version, isFaulty,
		envFloat("ERROR_RATE", 0, logger),
		envInt("SLOW_MS", 1000, logger),
		envString("DATA_DIR", ""))

	if strings.EqualFold(os.Getenv("CRASH_ON_START"), "true") {
		logger.Error("CRASH_ON_START is set, exiting with code 1")
		os.Exit(1)
	}
	if isFaulty {
		logger.Error("startup config validation failed: UPSTREAM_URL is not set, serving but not ready")
	}

	srv := &http.Server{Addr: ":" + envString("PORT", "8080"), Handler: s.routes(), ReadHeaderTimeout: 5 * time.Second}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		<-ctx.Done()
		logger.Info("shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(shutdownCtx)
	}()

	logger.Info("starting", "addr", srv.Addr, "error_rate", s.errorRate, "slow_ms", s.slowMS, "data_dir", s.dataDir, "faulty", isFaulty)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server failed", "error", err.Error())
		os.Exit(1)
	}
}
