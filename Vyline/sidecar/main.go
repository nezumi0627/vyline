// vyline-tailscale-sidecar — Vyline バックエンドを tailnet に公開する Go サイドカー。
//
// Tailscale 本体は Vyline (Bun/TypeScript) から直接組み込めないため、
// tsnet を使った小さな Go プロセスとして分離し、バックエンドが
// supervisor 経由で起動・監視する。制御は localhost の HTTP API で行う。
//
// 信頼ルール: このサイドカーのリスナーは tailnet インターフェース上にだけ
// 開く。tailnet に参加できるのは所有者のデバイスだけなので、プロキシした
// リクエストには X-Vyline-Local-Request: 1 を付け、バックエンドの
// ローカル扱いにする。あわせて X-Vyline-Tailnet-User に接続元ユーザーを残す。
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/tsnet"
)

type config struct {
	backendURL  string
	controlAddr string
	stateDir    string
	hostname    string
	listenAddr  string
	authKey     string
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func loadConfig() config {
	return config{
		backendURL:  envOr("VYLINE_BACKEND_URL", "http://127.0.0.1:3000"),
		controlAddr: envOr("VYLINE_TAILSCALE_CONTROL_ADDR", "127.0.0.1:48157"),
		stateDir:    envOr("VYLINE_TAILSCALE_STATE_DIR", "tailscale-state"),
		hostname:    envOr("VYLINE_TAILSCALE_HOSTNAME", "vyline"),
		listenAddr:  envOr("VYLINE_TAILSCALE_LISTEN", ":3000"),
		authKey:     os.Getenv("TS_AUTHKEY"),
	}
}

// node は tsnet サーバーのライフサイクルを管理する。
type node struct {
	cfg     config
	backend *url.URL

	mu       sync.Mutex
	server   *tsnet.Server
	listener net.Listener
	httpSrv  *http.Server
	started  bool
}

func (n *node) start(ctx context.Context) error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.started {
		return nil
	}
	server := &tsnet.Server{
		Hostname: n.cfg.hostname,
		Dir:      n.cfg.stateDir,
		AuthKey:  n.cfg.authKey,
	}
	if err := server.Start(); err != nil {
		return fmt.Errorf("tsnet start: %w", err)
	}
	listener, err := server.Listen("tcp", n.cfg.listenAddr)
	if err != nil {
		_ = server.Close()
		return fmt.Errorf("tsnet listen: %w", err)
	}
	proxy := httputil.NewSingleHostReverseProxy(n.backend)
	originalDirector := proxy.Director
	proxy.Director = func(r *http.Request) {
		originalDirector(r)
		r.Header.Set("X-Vyline-Local-Request", "1")
		r.Header.Set("X-Vyline-Tailnet", "1")
		if user := n.whoIs(r.Context(), server, r.RemoteAddr); user != "" {
			r.Header.Set("X-Vyline-Tailnet-User", user)
		}
	}
	proxy.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, err error) {
		log.Printf("proxy error: %v", err)
		http.Error(w, "vyline backend unavailable", http.StatusBadGateway)
	}
	httpSrv := &http.Server{Handler: proxy}
	n.httpSrv = httpSrv
	n.server = server
	n.listener = listener
	n.started = true
	go func() {
		if err := httpSrv.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Printf("tailnet listener stopped: %v", err)
		}
	}()
	log.Printf("tailnet listener on %s (hostname %s)", n.cfg.listenAddr, n.cfg.hostname)
	return nil
}

func (n *node) stop() error {
	n.mu.Lock()
	defer n.mu.Unlock()
	if !n.started {
		return nil
	}
	n.started = false
	if n.httpSrv != nil {
		_ = n.httpSrv.Close()
		n.httpSrv = nil
	}
	if n.listener != nil {
		_ = n.listener.Close()
		n.listener = nil
	}
	if n.server != nil {
		err := n.server.Close()
		n.server = nil
		return err
	}
	return nil
}

// whoIs は接続元の tailnet ユーザー名を返す (取れなければ空文字)。
func (n *node) whoIs(ctx context.Context, server *tsnet.Server, remoteAddr string) string {
	client, err := server.LocalClient()
	if err != nil {
		return ""
	}
	who, err := client.WhoIs(ctx, remoteAddr)
	if err != nil || who == nil || who.UserProfile == nil {
		return ""
	}
	return who.UserProfile.LoginName
}

type statusResponse struct {
	Started      bool     `json:"started"`
	BackendState string   `json:"backendState"`
	AuthURL      string   `json:"authUrl,omitempty"`
	DNSName      string   `json:"dnsName,omitempty"`
	TailscaleIPs []string `json:"tailscaleIps,omitempty"`
}

func (n *node) status(ctx context.Context) statusResponse {
	n.mu.Lock()
	server := n.server
	started := n.started
	n.mu.Unlock()
	response := statusResponse{Started: started, BackendState: "Stopped"}
	if server == nil {
		return response
	}
	client, err := server.LocalClient()
	if err != nil {
		response.BackendState = "Unavailable"
		return response
	}
	status, err := client.Status(ctx)
	if err != nil || status == nil {
		response.BackendState = "Unavailable"
		return response
	}
	response.BackendState = string(status.BackendState)
	response.AuthURL = status.AuthURL
	if status.Self != nil {
		response.DNSName = strings.TrimSuffix(status.Self.DNSName, ".")
		for _, ip := range status.Self.TailscaleIPs {
			response.TailscaleIPs = append(response.TailscaleIPs, ip.String())
		}
	}
	return response
}

func writeJSON(w http.ResponseWriter, code int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(value)
}

func main() {
	cfg := loadConfig()
	backend, err := url.Parse(cfg.backendURL)
	if err != nil {
		log.Fatalf("invalid VYLINE_BACKEND_URL: %v", err)
	}
	n := &node{cfg: cfg, backend: backend}

	// 状態が既にある/認証キーがあるケースでは起動直後から参加を試みる。
	// 未ログインなら NeedsLogin になり、/login で URL を返す。
	startCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	if err := n.start(startCtx); err != nil {
		log.Printf("initial tsnet start failed (control API stays up): %v", err)
	}
	cancel()

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	mux.HandleFunc("/status", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, n.status(r.Context()))
	})
	mux.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if err := n.start(r.Context()); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
			return
		}
		status := n.status(r.Context())
		writeJSON(w, http.StatusOK, map[string]any{"authUrl": status.AuthURL, "backendState": status.BackendState})
	})
	mux.HandleFunc("/up", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if err := n.start(r.Context()); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, n.status(r.Context()))
	})
	mux.HandleFunc("/down", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if err := n.stop(); err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, n.status(r.Context()))
	})

	control := &http.Server{Addr: cfg.controlAddr, Handler: mux}
	go func() {
		log.Printf("control API on http://%s", cfg.controlAddr)
		if err := control.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("control API failed: %v", err)
		}
	}()

	signals := make(chan os.Signal, 2)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM)
	<-signals
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	_ = control.Shutdown(shutdownCtx)
	_ = n.stop()
}
