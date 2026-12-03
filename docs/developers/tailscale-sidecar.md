# Tailscale サイドカー連携

最終更新: 2026-12-02

Vyline を自分の tailnet（Tailscale のプライベートネットワーク）から
開けるようにするための構成。Tailscale 本体は Go ライブラリ (tsnet) として
しか組み込めないため、Bun 製バックエンドとは別プロセスの Go サイドカーに
分離し、バックエンドが内部で操作する。

## 構成

```text
tailnet 上のデバイス
  │ http://vyline:3000 (tailnet 内のみ)
  ▼
Go サイドカー (Vyline/sidecar, tsnet)
  │ reverse proxy → http://127.0.0.1:<backend port>
  ▼
Vyline バックエンド
```

- サイドカー: `Vyline/sidecar/main.go`。tsnet ノードとして tailnet に参加し、
  tailnet リスナーへのリクエストをバックエンドへプロキシする。制御 API を
  `127.0.0.1:48157` (既定) に持ち、状態取得・ログイン URL 発行・up/down を受ける。
- supervisor: `backend/src/tailscaleSidecar.ts`。バックエンド起動時に
  サイドカーを spawn し、終了時はバックオフ付きで再起動 (最大5回)。
  バイナリが無い環境では無効のまま本体は通常起動する。
- 管理 API: `backend/src/api/tailscale.ts` (`/api/tailscale/status|login|up|down`)。
  端末ローカル専用で、LAN モードでもサブデバイスからは到達できない。

## 信頼ルール (重要)

サイドカーのリスナーは tailnet インターフェース上にだけ開く。tailnet に
参加できるのは所有者のデバイスだけなので、プロキシ時に
`X-Vyline-Local-Request: 1` を付け、バックエンドのゲートではローカル扱いに
する。接続元ユーザーは `X-Vyline-Tailnet-User` に残す。

つまり **tailnet 参加 = Vyline へのフルアクセス** という信頼モデル。
tailnet への招待は Vyline への招待と同じ重みで扱うこと。

## ログイン

初回起動時は NeedsLogin。`POST /api/tailscale/login` が返す認証 URL を
ブラウザで開き、自分の Tailscale アカウントでログインする。ログイン状態は
`data/tailscale` (VYLINE_TAILSCALE_STATE_DIR) に保存され、再起動後も維持
される。ヘッドレス環境では `TS_AUTHKEY` 環境変数でも参加できる。

## Docker

Dockerfile の `sidecar` ステージで Go バイナリをビルドし、ランタイム
イメージの `/usr/local/bin/vyline-tailscale-sidecar` に配置する。
状態ディレクトリは `/app/data/tailscale` (data ボリューム内) になるため、
コンテナを作り直してもログインは維持される。

## 既知の制限: tailnet 経由の HTTP ではマイクが使えない

サイドカーの既定は `http://vyline:3000` の平文 HTTP です。ブラウザの
マイク API (getUserMedia) は secure context (HTTPS または localhost)
でしか提供されないため、tailnet 経由の HTTP 接続では通話の音声と
ボイスメッセージの録音が使えません。通話を使う場合は端末ローカルで
開くか、HTTPS 化 (Tailscale Serve 等) を別途行ってください。
