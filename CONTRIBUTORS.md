# Contributors

Vyline は、作者・メンテナー・コントリビューターの協力によって開発されています。
このページでは、プロジェクトの開発・保守・改善に貢献したメンバーを紹介します。

## Project Team

| Contributor | Role |
| --- | --- |
| [nezumi0627](https://github.com/nezumi0627) | Creator / Lead Developer |
| [YoseiUshida](https://github.com/youseiushida) | Maintainer |

## Contributors

| Contributor | Contributions |
| --- | --- |
| [tqmane](https://github.com/tqmane) | Android 版 LINE のデータベースインポート対応、フォーク（tqmane/vyline）からの同期によるバックエンド改善（認証・ストレージ・セキュリティ境界・通話・メディア・CI）、Linux support, Docker / Portainer integration, container delivery, and persistent-storage improvements |

### Ported contributions from tqmane/vyline

以下は [tqmane/vyline](https://github.com/tqmane/vyline)（tqmane のフォーク）で tqmane が実装し、Vyline へ移植した変更です。移植時の PR は squash merge のため、Git 履歴だけでは出所を追えません。この節を出所の記録とします。

- **Android 版 LINE のデータベースインポート対応** — PR [#142](https://github.com/vyline-dev/vyline/pull/142) を [#145](https://github.com/vyline-dev/vyline/pull/145) として取り込み。`androidBackupService.ts` など。Git 履歴には #142 の元コミット（`44e8ecb`〜`f991693`）が元の著者のまま残っており、tqmane が著者として記録されています。
- **フォークからの同期（2026-09-19、PR #173〜#228）** — 以下の領域の実装をフォークから移植しました。原実装の著者は tqmane（Nomura Yusuke 名義のコミットを含む）です。
  - 認証・資格情報: tokenStore の並行更新・削除競合防止（#187・#207）、アカウント資格情報の隔離（#185）、ペアリングトークンの原子的消費（#184）、LIFF 資格情報の分離（#182）
  - アカウント・設定: アカウント設定書込の直列化（#209・#211）、引継ぎアーカイブの堅牢化（#195、混合：上流 #118 由来の検査とフォーク由来の検査が混ざる）、アカウントディレクトリ所有者の分離（#199、混合：`safeId` の名前と旧実装は上流 #53、フォーク由来は新実装と `registryWrite`）
  - ストレージ・キャッシュ: 永続ストレージ使用量の表示（#174）、Docker キャッシュ配置（#177）、Android バックアップのストリーム書込（#176）、古い動画プレビューキャッシュの除去（#186）、部分解決グループキャッシュの再取得（#203、混合：関数は上流のもの、フォーク由来は新判定ロジックとコメント）
  - セキュリティ境界: 通話 WebSocket の Origin 検証（#220）、リモートアカウント境界の強制（#201）、診断出力の秘匿（#205）、feature lock 破損時の fail closed（#183）、Agent I 応答サイズ制限（#197）
  - 通話・メディア: 通話終了処理（#222）、通話メディアフレーム記録（#224）、メディア Range 解析（#215）、CDN リダイレクト検証（#217）、復号済みチャットプレビュー保持（#181）
  - その他: HTTP 診断メタデータ記録（#173）、サブデバイス管理の分離（#178）、コンテナの非 root 実行の CI 検証（#179）、プラグインツールの型チェック統一（#191）、コンテナ CI のネイティブ分離ビルド（#193）、QR ログイン失敗表示の無害化（#213）、Android 復元行のストリーム処理（#228）

  ただし次のものはフォーク由来ではありません。#180（`apt-get upgrade -y`）は上流 #135 が先に入れたもので、フォークは継承しただけです。#226（最初の既読時刻の保持）は上流の独立実装です。#175・#188・#190 はドキュメントのみの変更です。#189 は 2 行の一般的なイディオムで、帰属を決められません。

### Attribution

Vyline では、外部コントリビューターによる実装・調査・検証・改善を尊重します。
取り込まれた変更については、可能な限り Git の著者情報、元コミット、ライセンスおよび適切なクレジットを保持します。

個々の変更に関する詳細な著者情報は Git 履歴を正本とします。ただし上記のフォークからの同期分については、移植時に squash merge したため Git 履歴に出所が残っておらず、このファイルの「Ported contributions from tqmane/vyline」節を出所の記録とします。

---

Vyline に貢献してくださったすべての方に感謝します。
