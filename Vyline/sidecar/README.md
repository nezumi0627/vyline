# Vyline Tailscale sidecar

Vyline バックエンドを自分の tailnet から開けるようにする Go サイドカー。
Tailscale は Bun/TypeScript から直接組み込めないため、tsnet を使った
別プロセスにし、バックエンドが supervisor (`backend/src/tailscaleSidecar.ts`)
経由で起動・監視する。仕様は `docs/developers/tailscale-sidecar.md`。

## ビルド

```bash
cd Vyline/sidecar
go mod tidy   # 初回のみ (依存解決)
go build -o vyline-tailscale-sidecar .
```

配置先は supervisor が探す順に:

1. 環境変数 `VYLINE_TAILSCALE_SIDECAR` のパス (`off` で無効化)
2. `/usr/local/bin/vyline-tailscale-sidecar` (Docker イメージはこちら)
3. `Vyline/sidecar/vyline-tailscale-sidecar` (リポ直下でビルドした場合)

## ログイン

初回は未ログイン (NeedsLogin) で起動する。バックエンドの
`POST /api/tailscale/login` が認証 URL を返すので、それをブラウザで開いて
自分の Tailscale アカウントでログインする。状態は
`VYLINE_TAILSCALE_STATE_DIR` (既定: バックエンドの `data/tailscale`) に残る。
認証キーを使う場合は `TS_AUTHKEY` を環境変数で渡す。
