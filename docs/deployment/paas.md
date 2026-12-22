# PaaS へのデプロイ（Fly.io / Render / Railway）

最終更新: 2026-12-23

Vyline は常時接続の LINE セッションを保持するため、**常時起動の1インスタンス**で
運用するのが前提です。スリープする無料枠や、リクエストごとに起動する
サーバーレス環境には向きません。

## セキュリティ前提（必読）

Vyline のバックエンドはローカル利用を前提に設計されています。管理 API
（プラグインのインストールなど、バックエンドの権限でコードを実行する
機能を含む）を **公開 URL にそのまま晒してはいけません**。PaaS の公開
エンドポイントを使う場合は、必ず次のいずれかで認証付きの入り口を用意
してください。

- Fly.io のプライベートアクセス（`flyctl proxy` / WireGuard）— fly.toml は
  この前提で公開 HTTP サービスを持ちません
- Cloudflare Tunnel + Cloudflare Access を前段に置く
- oauth2-proxy などの認証プロキシを前段に置き、JWT を Vyline でも確かめる
  （[セルフホスティング 4a](../selfhosting.md#4a-ほかの認証プロキシで外部公開する場合oauth2-proxypomerium-など)）
- 内蔵の Tailscale サイドカーで tailnet 内からアクセスする

イメージは変更可能なデータを2か所に持ちます。

- `/app/data` — アカウント、SQLite、Tailscale の状態
- `/app/storage` — メディアやキャッシュ

PaaS の永続ボリュームは1つだけのことが多いため、各サービスの定義ファイルでは
`VYLINE_STORAGE_DIR` などの環境変数で `/app/storage` 配下を `/app/data/storage`
へ寄せ、**ボリューム1つで完結**させています。

## Fly.io（推奨）

リポジトリ直下の `fly.toml` がそのまま使えます（東京リージョン `nrt`、
常時起動、ボリューム `/app/data`）。`fly deploy` はローカルのチェックアウトを
起点にルート `Dockerfile` でビルドするため、clone 時にサブモジュールを取得して
おく必要があります（`git clone --recurse-submodules https://github.com/nezumi0627/vyline.git`、
または clone 後に `git submodule update --init --recursive`）。サブモジュールなしの
clone では `tools/` 等が欠けてビルドが失敗します。公開 HTTP サービスは持たないため、
アクセスは `flyctl proxy 3000 -a vyline` でトンネルを開いて
`http://localhost:3000` から行います。flyctl proxy は Machine の
プライベート IPv6 アドレスへ接続するため、プリセットでは
`VYLINE_HOST=::`（デュアルスタック待ち受け）を設定しています。

```bash
fly apps create vyline            # fly.toml の app 名と合わせる
fly volumes create vyline_data --region nrt --size 10
fly deploy
```

目安: shared-cpu-1x / 1GB で月 $8〜11 程度。`auto_stop_machines` は
LINE の常時接続が切れるため無効にしてあります。

## Render

リポジトリ直下の `render.yaml`（Blueprint）で Web Service + 永続ディスク
（`/app/data`、10GB）が定義済みです。GitHub リポジトリを Render に接続し、
Blueprint を選ぶだけで構築されます。リージョンはシンガポールです
（Render に東京リージョンはありません）。

Render の Web Service は常に公開 URL を持ちます。前段のセキュリティ前提
のとおり、**Cloudflare Access 等の認証付きエッジと併用しない限り
使わないでください**。

## Railway

Dockerfile をそのまま使えます。Fly.io と同じく、ビルドはローカルのチェックアウトを
起点にするため、clone 時にサブモジュールを取得しておく必要があります
（`git clone --recurse-submodules https://github.com/nezumi0627/vyline.git`、
または clone 後に `git submodule update --init --recursive`）。サブモジュールなしの
clone では `tools/` 等が欠けてビルドが失敗します。プロジェクトに Volume を追加し、
マウント先を `/app/data` にしたうえで、Fly.io / Render と同じ
ストレージ系環境変数を設定してください。

| 環境変数 | 値 |
| --- | --- |
| `VYLINE_STORAGE_DIR` | `/app/data/storage` |
| `VYLINE_CDN_CACHE_DIR` | `/app/data/storage/cache/cdn-cache` |
| `VYLINE_ICON_CACHE_DIR` | `/app/data/storage/cache/icons` |
| `VYLINE_MEDIA_STORAGE_DIR` | `/app/data/storage/saved-media` |

## 注意点

- LAN モード（LAN_ACCESS）は PaaS では有効化しないでください。公開の
  入り口は上記の認証付きエッジに限定し、バックエンド自体は
  プライベートな側に置くのが前提です。サブデバイス認証などの前提は
  [サブデバイス](../subdevices.md) を参照してください。
- Tailscale サイドカーは userspace（tsnet）実装のため、PaaS でも
  `/dev/net/tun` なしで動作します。使う場合は通常どおり認証 URL から
  ログインしてください。
- バックアップは `/app/data` ボリューム全体が対象です。
