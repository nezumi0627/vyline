# セルフホスティング（Docker 自宅サーバー）

最終更新: 2026-12-23

Vyline はバックエンド（BFF）とフロントエンド（React ビルド）を 1 つの Bun プロセスで配信できます。Docker で自宅サーバーに立てれば、**複数端末（PC・スマホ・タブレット）から同じ LINE セッションを Web ブラウザで使え**、チャット履歴・画像・トークンはサーバー側に永続化されます。端末を変えても履歴は消えません。

---

## 1. Docker で起動（ワンコマンド）

リポジトリ直下で:

```bash
docker compose up -d --build
```

ブラウザで `http://localhost:3000` を開くとVylineが起動します（Compose配布時）。
初回導入の手順は[Docker導入ガイド](./install/docker.md)にまとめています。
**注意**: デフォルトではホストマシン（`127.0.0.1`）からのみアクセス可能です。スマホなどから使う場合は、[遠隔アクセス](#3-遠隔アクセス--tailscale)の手順に従ってください。

### 永続化されるデータ

Docker Compose の bind mount（`./data` → `/app/data`、`./storage` → `/app/storage`）に保存されます。

| データ                       | 場所                                |
| ---------------------------- | ----------------------------------- |
| セッション / トークン        | `/app/data/accounts/<accountId>/credentials.json`（旧 `data/tokens.json` は読み込み・移行互換のみ） |
| E2EE 鍵 / protocol storage   | `/app/data/vyline.sqlite` の `protocol_kv`（旧 `/app/data/accounts/<accountId>/protocol.json` は初回移行元のみ） |
| チャット履歴                 | `/app/data/accounts/<safe-id>/chatdb.sqlite`（旧 JSON は移行後も保持） |
| プロフィールキャッシュ       | `/app/data/vyline-cache-<account>.json` |
| スタンプ / sticon キャッシュ | `/app/data/cdn-cache/`                  |
| 送信済み・取得済みメディア   | `/app/storage/saved-media/`         |
| 操作ロック                   | `/app/data/feature-locks.json`          |

`docker compose down` してもデータは消えません。完全削除する場合は、停止後にホスト側の `./data` と `./storage` を確認してから削除します。

### バックアップ

ホスト側の bind mount を tar で退避:

```bash
tar czf vyline-backup-$(date +%Y%m%d).tar.gz data storage
```

---

## 2. 環境変数

| 変数                 | デフォルト                          | 説明                                                                   |
| -------------------- | ----------------------------------- | ---------------------------------------------------------------------- |
| `PORT`               | `3001`（Docker Compose では `3000`） | listen ポート                                                          |
| `VYLINE_HOST`        | `127.0.0.1`             | bind アドレス／Docker では `0.0.0.0`                                   |
| `VYLINE_LAN_ACCESS`  | `false`                 | `true` のときだけ同一LANからアクセス可能／未認証APIは拒否される           |
| `VYLINE_DATA_DIR`    | `data/`                 | トークン / 履歴などのデータ場所                                         |
| `VYLINE_CHAT_CACHE_ACCOUNTS` | `1` | メモリに常駐させるアカウント履歴キャッシュ数（SQLiteの保存量は制限しない） |
| `VYLINE_STORAGE_DIR` | `storage/`             | 永続ストレージ（保存メディア、プロフィール等）の場所                    |
| `VYLINE_CORS_ORIGIN` | `http://localhost:5173` | 許可するブラウザオリジン／**直接開く場合は設定不要**（下を参照） |
| `VYLINE_STATIC_DIR`  | `src/desktop/dist/`    | 配信するフロントビルドの場所                                           |

`VYLINE_CORS_ORIGIN` は、`http://localhost:3001` や `http://IP:3001` を直接開くなら不要です。Docker の既定の設定では、`tailscale serve` や HTTPS のリバースプロキシを通すときも要りません。`http://` のプロキシが Host を書き換える場合は、開く URL を設定します。ほかに、次の場合に設定します。複数あるときはカンマで区切ります。

- 別オリジンのページから API を呼ぶ場合: そのページのオリジン
- Vyline が `127.0.0.1` で待ち受け（Docker を使わないときの既定）、`tailscale serve`・リバースプロキシ・Cloudflare Tunnel を通して開く場合: ブラウザで開く URL のオリジン（例: `https://<PC名>.<tailnet名>.ts.net`）。設定しないと `host not allowed` の 403 になります。認証プロキシの JWT の検証（`VYLINE_JWT_*` か `VYLINE_CF_ACCESS_*`）を設定していれば要りません

---

## 3. 遠隔アクセス — Tailscale

外出先から使う場合は、インターネットへ直接ポートを公開せず、Tailscale などのプライベートネットワークを使います。

PC と接続する端末に [Tailscale](https://tailscale.com/download) をインストールし、同じ tailnet に参加させておきます。

### Docker で動かす場合

`VYLINE_BIND_ADDRESS` と `VYLINE_LAN_ACCESS` は既定のまま（設定していたら外す）、Docker を動かす PC の [`tailscale serve`](https://tailscale.com/kb/1242/tailscale-serve) で tailnet に中継します。

1. PC で次を実行する。HTTPS が無効なら、有効にするための案内が出る

   ```bash
   tailscale serve --bg 3000
   ```

2. 表示された `https://<PC名>.<tailnet名>.ts.net` を、接続する端末で開く

やめるときは `tailscale serve --https=443 off` を実行します。

- この経路では端末の登録（QR）がなく、**同じ tailnet から接続できる人は全員、Vyline のすべてを操作できます**。ほかの人がいる tailnet では、Tailscale のアクセス制御で接続元を自分の端末に絞ってください。
- HTTPS を有効にすると、PC 名と tailnet 名が証明書の公開記録（Certificate Transparency）に載ります。
- `tailscale funnel` はインターネット全体に公開する別の機能です。Vyline には使わないでください。

### ソースから動かす場合

LANモードで起動し、端末ごとに登録します。

1. `VYLINE_LAN_ACCESS=true bun run server` で起動する
2. PC で `http://localhost:3001` を開き、設定 → サブデバイスから QR を表示して、端末で読み取る

LANモードは `0.0.0.0`（全ネットワークインターフェース）で待ち受けます。OS・ルーターのファイアウォールで不要な接続を遮断し、未認証端末を使わせないでください。`VYLINE_LAN_ACCESS=true` のとき、遠隔 API はペアリング済みサブデバイスに限定されます。

Vyline バックエンドは起動時および 30 秒ごとに Tailscale IP を検出し、候補 URL をログに出力します。

```text
Tailscale detected — Vyline accessible via Tailscale {"tailscaleIp":"100.x.y.z","url":"http://100.x.y.z:3001"}
```

URL がログに出ても、待受 bind・ファイアウォール・サブデバイスの登録が済んでいなければ接続できません。

> Tailscale は WireGuard ベースのメッシュ VPN で、外部公開やリバースプロキシより簡単かつ安全です。家族や自分専用の閉じたネットワークとして使えます。

## 3a. LAN 平文 HTTP の方針

- **既定は localhost のみ**です。`VYLINE_HOST` の既定値は `127.0.0.1` で、同じ PC からしかアクセスできません。
- **LAN は明示の opt-in**です。`VYLINE_LAN_ACCESS=true` のとき `0.0.0.0` で待ち受け、同一 LAN の端末からアクセスできるようになります。`VYLINE_LAN_ACCESS` が未設定のまま `VYLINE_HOST` を非 loopback にしただけでも LAN モードになります (S-01)。無効化には明示の `VYLINE_LAN_ACCESS=false` が必要です。
- **LAN 通信は平文 HTTP** です。TLS はありません。同じネットワーク上の誰でもセッションやメッセージ内容を読み取れる可能性がある前提で使ってください。信頼できる自宅 LAN 内だけでの利用を想定しています。
- **遠隔からの API はペアリング済みサブデバイスに限定**されます。未認証の端末からの API 呼び出しは拒否されます（`/auth/subdevices` のペアリングとハートビートを除く）。
- **外出先からの利用は Tailscale 経由を推奨**します。ポートをインターネットへ直接公開しないでください。公開が要る場合は Cloudflare Access（後述）、JWT を確かめられる認証プロキシ（[4a](#4a-ほかの認証プロキシで外部公開する場合oauth2-proxypomerium-など)）、または認証付き（Basic 認証など）の TLS 終端リバースプロキシを挟んでください。認証なしのプロキシで同一ホストのループバックへ転送すると、外部からの未認証リクエストがローカル扱いになり、保存済みアカウント一覧などが返ってしまいます。
- 起動時に LAN モードである旨の警告がログに出ます。設定画面のサブデバイス欄にも同じ注意を表示しています。

## 3b. ポートフォワード / リバースプロキシ

自宅ルーターで `3001` を外部公開するのは避けてください。**Tailscale（推奨）、Cloudflare Access、認証プロキシ（後述）のどれか、最低でもリバースプロキシ + Basic 認証**を挟むことを強く推奨します。

### Nginx 例

```nginx
server {
    listen 443 ssl;
    server_name vyline.example.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";  # WebSocket 対応
    }
}
```

---

## 4. Cloudflare Access で外部公開する場合

Cloudflare Access を使う場合も、Vyline のサブデバイス認証を有効にし、Cloudflare Access と二段階で保護してください。LINE セッションはアカウントと会話データへアクセスできるため、認証なしで公開しないでください。

### 手順（無料プラン）

1. **Cloudflare アカウント作成** → [dash.cloudflare.com](https://dash.cloudflare.com)
2. **ドメインを追加**（Cloudflare ネームサーバーに切り替え）。お持ちでない場合は `*.trycloudflare.com` の一時トンネルで試用可
3. **Zero Trust** を有効化（無料枠: 50 ユーザーまで）
   - Cloudflare dashboard → Zero Trust → Set up → プランは Free を選択
4. **Cloudflare Tunnel** を作成
   - Zero Trust → Networks → Tunnels → Create a tunnel → **Cloudflared** を選択
   - 公開ホスト名: `vyline.example.com` → Service: ホスト上で動く場合は `http://localhost:3000`。Cloudflare Tunnel をコンテナで動かす場合は同じ Docker ネットワーク内の Vyline サービス名を指定
   - 表示されるインストールコマンドを**自宅サーバー（Docker ホスト）**で実行:

     ```bash
     sudo cloudflared service install <トークン>
     ```

     （または docker-compose に cloudflared コンテナを追加しても可）
5. **Access Application** を設定
   - Zero Trust → Access → Applications → Add an application → **Self-hosted**
   - ドメイン: `vyline.example.com`
   - ポリシー: **Allow** — 許可するのは自分のメールアドレスのみ
   - 認証方式: One-time PIN（メール）が手軽。Google / GitHub 連携も可
6. **ブラウザでアクセス**: `https://vyline.example.com` → メール OTP で認証 → Vyline が開く

### 完成系

```text
スマホ・PC ブラウザ
   │ https://vyline.example.com
   ▼
Cloudflare Access（OTP 認証）
   │ Cloudflare Tunnel (cloudflared)
   ▼
自宅サーバー :3000 (Vyline Docker)
   └─ ./data ディレクトリ（トークン・履歴・画像）
```

接続後は、初めて使うブラウザをPC側のサブデバイス設定からQRで登録します。スマホはホーム画面に追加して使えます。

---

## 4a. ほかの認証プロキシで外部公開する場合（oauth2-proxy・Pomerium など）

ログインの画面とセッションは認証プロキシに任せ、Vyline はプロキシが付ける JWT を全リクエストで確かめます。通話の WebSocket も含みます。例外は `/healthz` だけです。プロキシを通らずに届いたリクエストや、許可していない人のリクエストは 401 になります。

| 変数 | 必須 | 説明 |
| --- | --- | --- |
| `VYLINE_JWT_ISSUER` | はい | 発行元。`iss` と完全に一致するものだけ通す |
| `VYLINE_JWT_AUD` | はい | `aud`。oauth2-proxy ではクライアント ID |
| `VYLINE_JWT_HEADER` | はい | JWT が入る専用のヘッダー名。`Authorization`・`Cookie`・`Cf-*`・`X-Vyline-*`・`X-Forwarded-*` などは使えない |
| `VYLINE_JWT_ALLOWED` | はい | 通す人。`sub:<値>` か `email:<アドレス>` をカンマで区切る。ワイルドカードは使えない |
| `VYLINE_JWT_JWKS_URL` | 発行元による | 公開鍵の URL（`https` だけ）。省略すると、発行元の `/.well-known/openid-configuration` から調べる |

- **許可した人は、持ち主と同じ権限になります。** 保存済みの全アカウントを操作でき、トークンも読めます。自分だけを指定してください。
- `VYLINE_JWT_ALLOWED` には、変わらない `sub` がおすすめです。`email` で通すのは、JWT の `email_verified` が `true` のときだけです。
- 署名は RS256 と ES256 に対応します。
- 発行元が `https` の URL でないとき（Pomerium の既定）と、公開鍵が発行元と別のホストにあるとき（Google など）は、`VYLINE_JWT_JWKS_URL` が必要です。
- 設定が足りないとき、`VYLINE_CF_ACCESS_*` も設定したときは起動しません。
- LAN モード（`VYLINE_LAN_ACCESS=true` など。[3a](#3a-lan-平文-http-の方針) を参照）で、プロキシが別のホストやコンテナにあるときは、サブデバイスの登録も必要です。

### oauth2-proxy

v7.15.6 で確かめた手順です。JWT を渡すのに使う [alpha 設定](https://oauth2-proxy.github.io/oauth2-proxy/configuration/alpha-config)は予告なく変わることがあるため、ほかの版では公式の文書も確認してください。`--set-authorization-header` は `Authorization` を使うため、Vyline では使えません。

`alpha.yaml`:

```yaml
server:
  bindAddress: 127.0.0.1:4180
providers:
  - id: oidc
    provider: oidc
    clientID: <クライアント ID>
    clientSecret: <クライアントシークレット>
    scope: openid email offline_access
    oidcConfig:
      issuerURL: https://idp.example.com
      emailClaim: email
      audienceClaims: [aud]
upstreamConfig:
  upstreams:
    - id: vyline
      path: /
      uri: http://127.0.0.1:3000
injectRequestHeaders:
  - name: X-Id-Token
    values:
      - claimSource:
          claim: id_token
```

`oauth2-proxy.cfg`:

```toml
cookie_secret = "<openssl rand -hex 16 の結果>"
cookie_refresh = "30m"
email_domains = ["*"] # 通す人は VYLINE_JWT_ALLOWED で絞る
redirect_url = "https://vyline.example.com/oauth2/callback"
skip_provider_button = true
```

`oauth2-proxy --config oauth2-proxy.cfg --alpha-config alpha.yaml` で起動します。TLS を前段のプロキシで終端するときは、`Host` をそのまま渡してください。Vyline の環境変数（Docker Compose では `.env` に書く）:

```bash
VYLINE_JWT_ISSUER=https://idp.example.com
VYLINE_JWT_AUD=<クライアント ID>
VYLINE_JWT_HEADER=X-Id-Token
VYLINE_JWT_ALLOWED=sub:<自分の sub>
```

- **期限切れ**: ID トークンの期限が切れると 401 になります。`cookie_refresh` を ID トークンの有効期間より短くすると、oauth2-proxy が自動で更新します。IdP がリフレッシュトークンを発行し、更新のときに ID トークンも返すことが前提です。
- **Entra ID**: `issuerURL` と `VYLINE_JWT_ISSUER` は、テナント ID を入れた v2.0 の `https://login.microsoftonline.com/<テナント ID>/v2.0` にします。v1.0（`sts.windows.net`）と `common` は使えません。ID トークンに `email_verified` が無いため、許可は `sub` で指定します。`email` も無くログインに失敗するときは、`emailClaim: sub` にします。
- **`sub` の調べ方**: ログインした後に `https://vyline.example.com/oauth2/userinfo` を開き、`user` の値を使います。Entra ID の `sub` はアプリごとに違う値で、オブジェクト ID とは別です。

### Pomerium

v0.34.4 で確かめた手順です。Pomerium 自身が署名する `X-Pomerium-Jwt-Assertion` を使います。次は、今の設定に追加する部分だけの例です。

```yaml
# openssl ecparam -genkey -name prime256v1 -noout -out ec_private.pem
signing_key_file: /pomerium/ec_private.pem
routes:
  - from: https://vyline.example.com
    to: http://127.0.0.1:3000
    pass_identity_headers: true
    preserve_host_header: true # 通話の WebSocket の Origin の確認に必要
    allow_websockets: true
    policy:
      - allow:
          or:
            - email:
                is: me@example.com
```

既定では `iss` と `aud` がホスト名だけになる（`https://` が付かない）ため、公開鍵の URL も指定します。

```bash
VYLINE_JWT_ISSUER=vyline.example.com
VYLINE_JWT_AUD=vyline.example.com
VYLINE_JWT_HEADER=X-Pomerium-Jwt-Assertion
VYLINE_JWT_ALLOWED=sub:<自分の sub>
VYLINE_JWT_JWKS_URL=https://vyline.example.com/.well-known/pomerium/jwks.json
```

Pomerium の JWT には真偽値の `email_verified` が入らないため、許可は `sub` で指定します。値は、ログインした後に `https://vyline.example.com/.pomerium/user` を開くと見られます。

### 設定できたかの確認

Vyline を動かしているホストで、プロキシを通さずにアクセスします。

```bash
curl -i http://127.0.0.1:3000/api/auth/accounts
```

401 と `proxy jwt verification failed` が返れば、検証が効いています。200 や別の文面が返るときは、環境変数が Vyline に届いていません。直すまで公開しないでください。

---

## 5. 複数端末の扱い

- **LINE 側の仕様**: LINE のログインセッション数には制限があります。Vyline は `IOSIPAD` 相当のセッションで動くため、公式アプリとの併用状況によっては古いセッションが失効する場合があります。
- Vyline は複数アカウント対応です。アカウントごとに `./data/accounts/<accountId>/credentials.json` に保存され、ログイン画面から切り替えできます。（旧 `./data/tokens.json` は読み込み・移行互換のみ）
- セッションが失効した場合は Vyline のログイン画面から再度 QR / Email ログインしてください（過去の履歴は `./data` に残っています）。

---

## 6. 注意点

- **自己責任**: LINE 非公式クライアントです。アカウント停止リスクがあり、メインアカウント利用は推奨しません。
- **アクセス保護**: 認証なしの外部公開は LINE アカウントを乗っ取られるのと同じです。必ず Cloudflare Access 等で保護してください。
- **E2EE 過去鍵**: Desktop から抽出した E2EE 鍵を使う構成では、`VYLINE_DATA_DIR` 配下の `desktop-e2ee-keys.json` も保護対象です。鍵・トークンを公開場所や共有バックアップへ置かないでください。
- **HTTPS**: Cloudflare Access を使えば自動で HTTPS になります。

---

## 参考

- [docs/development.md](./development.md) — 環境変数一覧
- [docs/distribution.md](./distribution.md) — 配布 / リリース
- [../Dockerfile](../Dockerfile) / [../docker-compose.yml](../docker-compose.yml) — 構成ファイル
