module vyline/sidecar

go 1.26

require tailscale.com v1.80.0

// Trivy container scan (run 47045939684) の Go バイナリ 100 件への対策として、
// 脆弱な推移依存を修正済みバージョンへ固定する。stdlib 分は Dockerfile の
// golang:1.26 化で解消する。バージョンは各 CVE の Fixed Version 以上を選定。
require (
	github.com/gorilla/csrf v1.7.3 // indirect
	github.com/insomniacslk/dhcp v0.0.0-20260719225207-c76316d4aa82 // indirect
	github.com/klauspost/compress v1.20.2 // indirect
	golang.org/x/crypto v0.59.0 // indirect
	golang.org/x/net v0.63.0 // indirect
	golang.org/x/text v0.44.0 // indirect
)
