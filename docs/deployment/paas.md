# PaaS へのデプロイ（Fly.io / Render / Railway）

Vyline は常時接続の LINE セッションを保持するため、**常時起動の1インスタンス**で
運用するのが前提です。スリープする無料枠や、リクエストごとに起動する
サーバーレス環境には向きません。

イメージは変更可能なデータを2か所に持ちます。

- `/app/data` — アカウント、SQLite、Tailscale の状態
- `/app/storage` — メディアやキャッシュ

PaaS の永続ボリュームは1つだけのことが多いため、各サービスの定義ファイルでは
`VYLINE_STORAGE_DIR` などの環境変数で `/app/storage` 配下を `/app/data/storage`
へ寄せ、**ボリューム1つで完結**させています。

## Fly.io（推奨）

リポジトリ直下の `fly.toml` がそのまま使えます（東京リージョン `nrt`、
常時起動、ボリューム `/app/data`）。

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

## Railway

Dockerfile をそのまま使えます。プロジェクトに Volume を追加し、
マウント先を `/app/data` にしたうえで、Fly.io / Render と同じ
ストレージ系環境変数を設定してください。

| 環境変数 | 値 |
| --- | --- |
| `VYLINE_STORAGE_DIR` | `/app/data/storage` |
| `VYLINE_CDN_CACHE_DIR` | `/app/data/storage/cache/cdn-cache` |
| `VYLINE_ICON_CACHE_DIR` | `/app/data/storage/cache/icons` |
| `VYLINE_MEDIA_STORAGE_DIR` | `/app/data/storage/saved-media` |

## 注意点

- 初回アクセス時は LAN モードを有効化せず、サービスの HTTPS 終端を
  そのまま使ってください。サブデバイス認証などの前提は
  [サブデバイス](../subdevices.md) を参照してください。
- Tailscale サイドカーは userspace（tsnet）実装のため、PaaS でも
  `/dev/net/tun` なしで動作します。使う場合は通常どおり認証 URL から
  ログインしてください。
- バックアップは `/app/data` ボリューム全体が対象です。
