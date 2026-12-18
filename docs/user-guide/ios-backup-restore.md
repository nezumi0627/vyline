# iOS バックアップから LINE 履歴を復元する

最終更新: 2026-12-18

---

## 概要

Vyline では、**iPhone（プライマリデバイス）で作成した暗号化バックアップ**からトーク履歴を取り込めます。

> **Beta**: 設定 → 詳細・復元 → iTunes / Apple Devices の復元から利用できます。
> 暗号化したローカルバックアップを読み取り、選択中の Vyline アカウントへ履歴を追加します。
> バックアップの検出・復元は Windows と macOS の既定保存先を確認します。見つからない場合は `IOS_BACKUP_ROOT` を設定してください。

> **重要**: **必ずプライマリデバイス（メインの iPhone）のバックアップを使ってください。**
> この手順はプライマリデバイスのバックアップを対象としています。サブデバイス（iPad、セカンダリ iPhone、LINE Desktop 等）のバックアップは対象外です。

> **注意**: Vyline が読み取るのは、PC に作成した**ローカル暗号化バックアップ**のみです。LINE アプリ内の「トークのバックアップ」（iCloud 保存）は Vyline の取り込み対象ではなく、この手順では不要です。

> 画像・動画・音声・ファイル・スタンプの実体も取り込みます。
> ただし、バックアップ内のファイルとメッセージを照合できない場合、そのメディアはスキップされます。

---

## 作業前の Snapshot

復元系の操作を試す前に、現在の Vyline データを Snapshot として保存しておくと安全です。

```bash
bun run vyl snapshot create before-ios-restore
bun run vyl snapshot list
```

問題が起きた場合は、作成済み Snapshot から復元できます。

```bash
bun run vyl snapshot restore snapshots/xxx.tar.gz --force
```

---

## 事前準備

- **iPhone（プライマリデバイス）**
- **USB ケーブル**（iPhone と PC を接続する用）
- **PC（Windows または macOS）**：Windows は iTunes または Apple Devices アプリがインストール済み。macOS は Finder（標準搭載）を使います
- **バックアップ時の暗号化パスワード**（忘れると復元不可）

### PC 側のソフトウェア

| ソフト | 入手先 |
| -------- | -------- |
| **Apple Devices**（推奨・Windows） | [Microsoft Store](https://apps.microsoft.com/detail/9ng5wzg8w2d4) |
| **iTunes（Microsoft Store 版・Windows）** | [Microsoft Store](https://apps.microsoft.com/detail/9PB2MZ1ZMB1S) |
| **Finder（macOS）** | 標準搭載のため追加インストール不要 |

> **注意**: 旧来の Win32 版 iTunes（Apple サイトからダウンロードするもの）も動作しますが、バックアップ保存先が `%APPDATA%\Apple Computer\MobileSync\Backup` になるため、Apple Devices / Store 版 iTunes（`%USERPROFILE%\Apple\MobileSync\Backup`）と異なります。どちらを使うかで保存先が変わる点に注意してください。

---

## 手順

### Step 1: ローカル暗号化バックアップを作成する

#### Windows の場合

1. iPhone を USB ケーブルで PC に接続
2. Apple Devices / iTunes を起動 → デバイスアイコン選択
3. **「バックアップを暗号化」** にチェック
   - **必須**: チェックしないとアプリ内データ（LINE の SQLite 等）が含まれません
4. パスワードを設定（**忘れないこと**。後で Vyline で入力します）
5. **「今すぐバックアップ」** をクリック
6. 完了まで待つ（初回は 10〜30 分程度）
7. **Apple Devices / iTunes を完全終了**（タスクマネージャでプロセスキル推奨）

> バックアップ保存先（参考）
>
> - Apple Devices: `%USERPROFILE%\Apple\MobileSync\Backup\`
> - iTunes (Store 版): `%USERPROFILE%\Apple\MobileSync\Backup\`
> - iTunes (Win32 版): `%APPDATA%\Apple Computer\MobileSync\Backup\`

#### macOS の場合

1. iPhone を USB ケーブルで Mac に接続
2. Finder を開き、サイドバーで iPhone を選択（初回は iPhone を「信頼」する）
3. 「一般」タブで **「ローカルバックアップを暗号化」** にチェック
   - **必須**: チェックしないとアプリ内データ（LINE の SQLite 等）が含まれません
4. パスワードを設定（**忘れないこと**。後で Vyline で入力します）
5. **「今すぐバックアップ」** をクリック
6. 完了まで待つ（初回は 10〜30 分程度）

> バックアップ保存先（参考）
>
> - Finder: `~/Library/Application Support/MobileSync/Backup/`

---

### Step 2: Vyline で履歴を取り込む

1. Vyline を起動
2. LINE にログインし、設定 → **詳細・復元** を開く
3. **iTunes / Apple Devices の復元** で対象バックアップを選ぶ
4. バックアップ作成時に設定した暗号化パスワードを入力し、復元を開始
5. 進捗が完了するまで Vyline を終了せずに待つ
6. チャット一覧で取り込まれた会話を確認する

バックアップの識別名にはデバイスの UDID が表示されます。複数ある場合は保存日時と UDID で選んでください。インポートは既存のチャット履歴へ追加マージし、元のバックアップは変更しません。

---

## よくある質問

### Q. 「暗号化済み」じゃないとダメ？

**はい**。暗号化なしのバックアップには LINE の SQLite ファイルが含まれません。必ず「バックアップを暗号化」にチェックして作成してください。

### Q. パスワードを忘れた

復元できません。iTunes/Apple Devices でパスワードを変更してから再度バックアップを作成してください。

### Q. サブデバイス（iPad など）でバックアップ作成できる？

**できません**。この手順はプライマリデバイス（メインの iPhone）のバックアップを対象としています。

### Q. LINE アプリ内の「トークのバックアップ」（iCloud）は必要？

**不要です**。Vyline が読むのは PC に作成したローカル暗号化バックアップのみで、iCloud に保存される LINE アプリ内のバックアップは取り込み対象ではありません。

### Q. メディア（画像・動画など）も復元される？

取り出せたファイルをメッセージの識別情報と照合して取り込みます。対応するファイルが見つからない場合や形式を判定できない場合はスキップされ、完了表示に復元・スキップ件数が出ます。

### Q. 以前の端末のバックアップがあるが使える？

そのバックアップが **暗号化されており、パスワードが分かっていれば** 使えます。UDID（デバイス識別子）が異なる場合は手動で選択してください。

### Q. 復元に失敗する

- パスワードが正しいか確認
- バックアップが暗号化済みか確認（暗号化なしは不可）
- Apple Devices / iTunes が完全に終了しているか確認（ロックされてると読めない）
- Vyline のログ（設定 → デバッグログ）を確認

---

## 技術的な補足

- **対象データ**: 暗号化された Apple ローカルバックアップ内の LINE データベースと、メッセージに対応づけられるメディアファイル
- **一時ファイル**: 抽出データは処理用の一時ディレクトリに置かれ、完了・失敗後に削除されます
- **取り込み方式**: チャット DB へ追加マージし、既存の会話を置き換えません
- **メディア照合**: メッセージ ID とメタデータを使ってファイルを探します。照合不能なファイルは復元されません
- **Beta の制約**: バックアップ検出・DB 解析・メディア対応付けの組み合わせによって、取り込めない会話やメディアが残る場合があります。復元後に件数を確認してください

---

## 関連ドキュメント

- [vyl CLI と Snapshot](../developers/vyl-cli.md)
- [技術解説と履歴取り出しの全経緯](../analysis/ios-backup-history-extraction.md)
