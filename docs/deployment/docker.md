# Docker デプロイ

最終更新: 2026-11-03

## ビルドと起動

```bash
export VYLINE_IMAGE=ghcr.io/nezumi0627/vyline:v1.2.4
docker compose pull
docker compose up -d
```

- 安定版 1.2.4 は `ghcr.io/nezumi0627/vyline:v1.2.4` です。アプリは `http://localhost:3000` で起動します（フロントエンド同梱）。
- Compose の既定値ではホストの `127.0.0.1:3000` にだけ公開され、他の端末からは接続できません。
- 永続データは `./data` と `./storage`（トークン・チャット DB・保存メディア等）。

## 更新

配布イメージを使う場合は、タグを新しいバージョンへ変えて取り直します。

```bash
export VYLINE_IMAGE=ghcr.io/nezumi0627/vyline:v<新しいバージョン>
docker compose pull
docker compose up -d
```

ソースからビルドして動かす場合だけ `git pull` の後に `docker compose up -d --build` を使います。

更新前に `data/` のバックアップを推奨（VylineBackup またはディレクトリコピー）。

## 環境変数

| 変数 | 既定 | 説明 |
| --- | --- | --- |
| `PORT` | `3000` | リッスンポート |
| `VYLINE_HOST` | `0.0.0.0` | バインドアドレス |
| `VYLINE_BIND_ADDRESS` | `127.0.0.1` | Compose がホスト側で公開するアドレス。認証プロキシなしで `0.0.0.0` にすると、**認証なしで LAN に公開される** |
| `VYLINE_LAN_ACCESS` | `false` | Docker では `false` のままにする（`true` にすると PC からの API も拒否される） |
| `VYLINE_DATA_DIR` | `/app/data` | 永続データ |
| `VYLINE_STORAGE_DIR` | `/app/storage` | 保存メディアなどの永続ストレージ |
| `VYLINE_CORS_ORIGIN` | `http://localhost:5173` | CORS 許可オリジン |
| `VYLINE_API_ADMIN_SECRET` | 未設定 | 公開 API (/v1) の管理トークン発行用 |

## 注意

- 初回ログイン（QR / メール）はブラウザから行う。
  セッションは `data/accounts/<accountId>/credentials.json` に保存されるため、ボリュームの永続化が必須。（旧 `data/tokens.json` は読み込み・移行互換のみ）
- E2EE 鍵など機密データを含むため `data/` を公開リポジトリやイメージに含めないこと。
- Tailscale から使う場合は、設定は既定のまま `tailscale serve` を使います（[手順](../selfhosting.md#docker-で動かす場合)）。
- LAN の端末の登録（QR）は、Docker では使えません。使う場合は[ソースから起動](../subdevices.md)してください。

遠隔から使うときの注意点は [セルフホストガイド](../selfhosting.md) を参照してください。
