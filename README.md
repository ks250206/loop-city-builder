# Loop City

![Loop City 港湾都市ジオラマ](public/art/hero-harbor.svg)

半年ごとの行政判断とデッキ構築で都市を育て、**16年（32ターン）・4回の選挙**と産業転換を乗り越える**都市経営ローグライト**です。

- **プレイ（GitHub Pages）**: https://ks250206.github.io/loop-city-builder/
- **詳細設計書**: [docs/game-design.md](docs/game-design.md)

---

## ゲームの特徴

- **土地利用と自動産業連鎖（12×12盤面）**
  - 平地・鉱床・水際を道路で市庁舎と接続し、`鉱山 → 製鉄所 → 工房 → 港` の生産・自動輸出ラインを構築します。
  - 条件を満たすと**駅前商店街**・**自動車産業**・**研究地区**などの地区が成立します。
- **行政デッキ構築**
  - 初期デッキ 10 枚・手札 5 枚・行政力 3 で毎期を進行。盤面に建てた施設カードは山札から抜けるため、都市が育つほど政策・投資カードを引きやすくなります。
  - 偶数ターンの 3 択報酬、再選時の特性選択とカード強化／除去、手札事故を補う基本行政（道路延伸・休止／再開・売却・緊急融資・堤防建設）を備えています。
- **5派閥と有理数開票による選挙**
  - 労働組合・資本家・住民派・環境派・科学技術派の重みと支持点が都市構造に応じて毎期変化します。
  - T8・T16・T24・T32 に `0.55A + 0.30S + 0.15K`（任期目標未達時は `-5`）を厳密な有理数演算で採点し、丸め前 `50.0` 以上で当選となります。
- **4シナリオ × 3市長 & シード再現**
  - **シナリオ**: 港湾都市（標準）／科学都市／環境都市／危機生存
  - **市長**: 開発型市長／研究型市長／調整型市長（初期デッキの固有カードが変化）
  - 地形・山札・報酬・イベントの乱数を 4 系統に分離しており、同じシードで同一マップ・同一展開を再挑戦できます。
- **3D ジオラマ描画・Web Audio・アクセシビリティ**
  - Pixi.js 8 + `@pixi/3d` による 3D 都市ジオラマ（未対応環境では自動で 2D アイソメトリックへフォールバック。URL に `?renderer=2d` を付けて強制切替も可能）。
  - 外部音声ファイル不要の Web Audio API 合成 SFX（16 種）と都市ムード連動の環境音 BGM。
  - Canvas と独立した **DOM 座標一覧・施設一覧**、キーボード操作、動きの軽減設定、IndexedDB による自動保存＆リロード復帰に対応しています。

---

## 操作方法

| 操作 | 内容 |
|---|---|
| ドラッグ | カメラ回転（視点移動） |
| ホイール / `＋` `−` ボタン | ズームイン／アウト |
| クリック / タップ | マス・施設の選択、建設時の仮置き→確定（2ステップ） |
| `1` 〜 `6` | 手札のカードを選択 |
| `↑` `↓` `←` `→` | 盤面カーソル移動 |
| `Enter` | 非建設カードの実行、建設モード時の仮置き／確定 |
| `Esc` | 選択キャンセル／モーダルを閉じる |

---

## 技術スタック

| 領域 | 採用技術 |
|---|---|
| ランタイム / パッケージ管理 | Node.js 26 (`26.13.0`), pnpm 12 (`12.21.0`) |
| UI / ルーティング | Solid 2.0 (`solid-js`, `@solidjs/web`), `@solidjs/router` 2.0 (Hash Router), Tailwind CSS 4 |
| ビルド / ツールチェーン | Vite Plus 1.9 (`vp`), `@solidjs/vite-plugin` 3.0, TypeScript 7.0, Vitest 5 |
| 描画 | Pixi.js 8 + `@pixi/3d` 0.1（2D アイソメトリックフォールバック付き） |
| 音声 / 永続化 | Web Audio API（純合成）, IndexedDB |
| デプロイ | GitHub Actions → GitHub Pages (`/loop-city-builder/`) |

---

## セットアップとコマンド

### 必要環境
- Node.js `>= 26.0.0`
- pnpm `12.x`

### 開発・テスト・ビルド

```bash
# 依存パッケージのインストール
pnpm install

# 開発サーバー起動 (http://localhost:5173/loop-city-builder/)
pnpm dev

# 型検査 (src/ + scripts/)
pnpm typecheck

# ユニット＆回帰テスト実行
pnpm test

# Lint / フォーマット確認
pnpm check

# 本番ビルド (dist/ 出力)
pnpm build
```

### 自動プレイによるバランス検証 CLI

描画を起動せず、固定シード群で複数戦略（`industrial`, `science`, `balanced`, `random`, `passive`）の勝率・選挙脱落率・財政破綻率・手詰まり率を比較できます。

```bash
# 標準シナリオを 20 シードで比較
pnpm autoplay -- --seeds 20

# 条件指定・JSON 出力（リプレイ用コマンド列と状態ハッシュ付き）
pnpm autoplay -- --seeds 100 --strategies industrial,science,balanced --scenario port_city --mayor developer --json > report.json
```

---

## ディレクトリ構成

```text
.
├── docs/
│   └── game-design.md        # 詳細設計書・数値モデル・バランス検証計画
├── public/art/               # タイトルジオラマ・市長ポートレート SVG
├── scripts/
│   └── autoplay.ts           # ヘッドレス自動プレイ比較ランナー
├── src/
│   ├── engine/               # 純粋 TypeScript シミュレーション（DOM/描画非依存）
│   │   ├── content.ts        # カード・建物・市長・シナリオ・公約・特性定義
│   │   ├── mapGen.ts         # 12×12 地形生成・到達検証
│   │   ├── settlement.ts     # 半年決算・電力・生産・貿易・派閥・因果追跡
│   │   ├── simulation.ts     # applyCommand・デッキ循環・イベント・選挙・報酬
│   │   ├── rational.ts       # 厳密な有理数演算（選挙採点）
│   │   ├── rng.ts            # 4系統独立シード PRNG
│   │   └── __tests__/        # 仕様追試・回帰テスト (60 tests)
│   ├── renderer/             # Pixi.js 8 + @pixi/3d レンダラー & 2D フォールバック
│   ├── audio/                # Web Audio 合成効果音 & 環境音エンジン
│   ├── storage/              # IndexedDB トランザクション永続化
│   ├── state/                # Solid 2.0 リアクティブゲームストア
│   ├── components/           # HUD・手札・インスペクタ・各種モーダル
│   └── pages/                # Home / NewRun / City / Result 画面
└── .github/workflows/
    └── deploy.yml            # GitHub Pages 自動ビルド＆デプロイ
```

---

## ライセンス

[MIT License](LICENSE)
