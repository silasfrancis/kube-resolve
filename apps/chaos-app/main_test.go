package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testServer(faulty bool, rate float64, dir string) (*server, http.Handler) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s := newServer(log, "test", faulty, rate, 10, dir)
	return s, s.routes()
}

func do(h http.Handler, method, url string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, url, nil))
	return rec
}

func TestHealthz(t *testing.T) {
	_, good := testServer(false, 0, "")
	if c := do(good, "GET", "/healthz").Code; c != 200 {
		t.Fatalf("good build healthz = %d", c)
	}
	_, bad := testServer(true, 0, "")
	if c := do(bad, "GET", "/healthz").Code; c != 503 {
		t.Fatalf("faulty build healthz = %d", c)
	}
	if c := do(bad, "GET", "/livez").Code; c != 200 {
		t.Fatalf("faulty build livez = %d, must stay 200", c)
	}
}

func TestErrorRate(t *testing.T) {
	_, h := testServer(false, 1, "")
	if c := do(h, "GET", "/error").Code; c != 500 {
		t.Fatalf("rate 1 = %d", c)
	}
	_, h = testServer(false, 0, "")
	if c := do(h, "GET", "/error").Code; c != 200 {
		t.Fatalf("rate 0 = %d", c)
	}
	if c := do(h, "GET", "/error?rate=1").Code; c != 500 {
		t.Fatalf("?rate=1 override = %d", c)
	}
}

func TestConfig(t *testing.T) {
	_, h := testServer(false, 0, "")
	if c := do(h, "POST", "/config?error_rate=1").Code; c != 200 {
		t.Fatalf("set config = %d", c)
	}
	if c := do(h, "GET", "/error").Code; c != 500 {
		t.Fatalf("after config error_rate=1, /error = %d", c)
	}
	if c := do(h, "POST", "/config?error_rate=7").Code; c != 400 {
		t.Fatalf("bad error_rate = %d", c)
	}
}

func TestLeakAndMetrics(t *testing.T) {
	_, h := testServer(false, 0, "")
	do(h, "GET", "/leak?mb=2")
	body := do(h, "GET", "/metrics").Body.String()
	for _, want := range []string{
		"chaosapp_leaked_bytes 2097152",
		`chaosapp_http_requests_total{path="/leak",code="200"} 1`,
		`chaosapp_http_request_duration_seconds_count{path="/leak"} 1`,
		`chaosapp_info{version="test",faulty="false"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics missing %q", want)
		}
	}
}

func TestUnknownPathLabel(t *testing.T) {
	_, h := testServer(false, 0, "")
	do(h, "GET", "/nope/123")
	if body := do(h, "GET", "/metrics").Body.String(); !strings.Contains(body, `path="other",code="404"`) {
		t.Fatal("unknown path should be labelled other")
	}
}

func TestCrashCallsExit(t *testing.T) {
	s, h := testServer(false, 0, "")
	got := make(chan int, 1)
	s.exit = func(c int) { got <- c }
	do(h, "GET", "/crash")
	select {
	case c := <-got:
		if c != 1 {
			t.Fatalf("exit code %d", c)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("exit not called")
	}
}

func TestFillCap(t *testing.T) {
	_, h := testServer(false, 0, t.TempDir())
	for i := 0; i < 2; i++ {
		if c := do(h, "POST", "/fill?mb=200").Code; c != 200 {
			t.Fatalf("fill %d = %d", i, c)
		}
	}
	if c := do(h, "POST", "/fill?mb=1").Code; c != 400 {
		t.Fatalf("fill past the cap = %d, want 400", c)
	}
}

func TestFill(t *testing.T) {
	dir := t.TempDir()
	_, h := testServer(false, 0, dir)
	if c := do(h, "POST", "/fill?mb=3").Code; c != 200 {
		t.Fatalf("fill = %d", c)
	}
	files, _ := filepath.Glob(filepath.Join(dir, "fill-*.bin"))
	if len(files) != 1 {
		t.Fatalf("want 1 fill file, got %d", len(files))
	}
	if st, _ := os.Stat(files[0]); st.Size() != 3<<20 {
		t.Fatalf("fill size %d", st.Size())
	}
	do(h, "DELETE", "/fill")
	if files, _ = filepath.Glob(filepath.Join(dir, "fill-*.bin")); len(files) != 0 {
		t.Fatal("DELETE /fill should remove files")
	}
	_, noDir := testServer(false, 0, "")
	if c := do(noDir, "POST", "/fill").Code; c != 400 {
		t.Fatalf("fill without DATA_DIR = %d", c)
	}
}
