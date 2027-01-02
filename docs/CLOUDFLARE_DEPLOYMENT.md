# Cloudflare deployment (M0 smoke test)

This guide deploys the Worker API and a small Pages test site. It does **not** make the existing `index.html` prototype a finished client for the new API; use `/qa.html` only for the two-browser authentication and realtime smoke test.

## 1. Log in and create the D1 database

Run these commands from the repository root:

```sh
npx wrangler login
npx wrangler d1 create trpgtools
```

Copy the `database_id` returned by Wrangler into `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "trpgtools"
database_id = "PASTE_THE_RETURNED_DATABASE_ID"
migrations_dir = "migrations"
```

Do not commit API tokens or secrets. If you use more than one Cloudflare account, set the correct account in Wrangler or add the selected account's `account_id` to the config.

## 2. Create the Pages project and set its exact origin

```sh
npx wrangler pages project create trpgtools --production-branch main
```

Wrangler prints the production `pages.dev` hostname. If the requested project name is already taken, Cloudflare may assign a hostname with a suffix. Use the **actual** hostname, without a trailing slash, for `APP_ORIGIN` in `wrangler.toml`:

```toml
[vars]
APP_ORIGIN = "https://YOUR_ACTUAL_PAGES_HOSTNAME"
```

The value must exactly match the browser's Pages origin; CORS and WebSocket Origin validation are strict.

## 3. Apply D1 migrations

```sh
npx wrangler d1 migrations list trpgtools --remote
npx wrangler d1 migrations apply trpgtools --remote
```

The repository currently has migrations `0001` through `0020`. Migration `0007_character_log_speaker.sql` adds `logs.speaker_display_name` and `logs.is_anonymous`, which the RoomHub implementation requires. Migration `0008_character_template.sql` adds `library_characters.template_json` and migrates legacy ToSuzu character metadata.

Before approving the apply prompt, compare `npx wrangler d1 migrations list trpgtools --remote` with the repository's `migrations/` directory and confirm that every migration through `0020` is applied exactly once. If any are pending, review each SQL file and take/verify a current D1 backup before applying them. Migration `0018_private_notes_save_id.sql` adds the nullable column `room_private_notes.last_save_id`. Existing notes retain their revision and contents. After the Worker and UI updates, refresh old tabs so they use the guarded page-exit save.

Migration `0019_board_palette.sql` adds `board_characters.additional_palette_json`. Existing board characters start with an empty list.

Migration `0020_room_variable_order.sql` adds `room_variables.sort_order` and assigns a position to each existing variable in its room's previous registration order. The updated Worker reads this column when loading a room. Apply the migration before deploying that Worker.

Apply pending migrations before deploying a Worker version that depends on their schema. This guide documents the procedure only; it does not authorize or perform a remote D1 migration.

## 4. Create the R2 image bucket

The image library requires an R2 bucket named `trpgtools-assets`, matching the `ASSETS` binding in `wrangler.toml`. Create it once before deploying the Worker:

```sh
npx wrangler r2 bucket create trpgtools-assets
```

This bucket stores player-owned images. The Worker generates object keys; clients never choose R2 paths.

## 5. Set Worker secrets and deploy

Generate two independent random values locally (do not put them in Git):

```sh
openssl rand -hex 32
openssl rand -hex 32
```

Then run each command and paste one generated value at its prompt:

```sh
npx wrangler secret put SESSION_SECRET
npx wrangler secret put BOOTSTRAP_SECRET
npx wrangler deploy
```

Keep `BOOTSTRAP_SECRET` private. It is required only to create the initial KP and room. The D1 singleton lock prevents concurrent first-time bootstrap requests from creating multiple initial rooms.

Use the Worker URL printed by `wrangler deploy` as the API URL in the QA page. Check:

```sh
curl https://YOUR_WORKER_HOST/api/health
```

Expected response includes `{"ok":true,"data":{"status":"ok"}}`.

## 6. Build and deploy the Pages smoke-test site

`npm run build:pages` builds the image library UI and writes `index.html`, `qa.html` and `images/` into `dist/`; it does not publish source files, migrations, or repository documentation. The image library page is `/images/images.html` (see `IMAGE_PICKER_UI.md`).

```sh
npm ci
npm run build:pages
npx wrangler pages deploy dist --project-name=trpgtools --branch main
```

Open `https://YOUR_ACTUAL_PAGES_HOSTNAME/qa.html` in two separate browsers.

## 7. Two-browser acceptance test

1. In browser A, enter the Worker API URL and bootstrap secret. Create the initial KP and room.
2. In browser A, issue a PL invite and copy the generated `/qa.html#invite=...` link.
3. Open that link in browser B. Enter the same Worker API URL and consume the invite.
4. Connect the WebSocket in both browsers. Each should receive a room snapshot.
5. Send a test log from A and confirm it appears in B; send one from B and confirm it appears in A.
6. Disconnect and reconnect one browser. Its snapshot should include the persisted logs and current room revision.
7. In browser A, revoke the test invite. Browser B's active socket should close, and a fresh invite consume using the revoked token should fail.

Record the result, browser pair, and any console/network errors before treating 0-3/0-4 as accepted.

## Current scope and limitations

- `/qa.html` is a temporary backend smoke-test harness, not the final TRPG session UI.
- `/images/images.html` is the image library UI (task 0-5). Opened from the character editor (`?character=`), it changes that character's portrait.
- The root `index.html` remains the legacy prototype and is not yet wired to the new API.
- The API covers bootstrap, invite lifecycle, session identity, socket tickets, realtime room events, the player-scoped image library, character reads, and the portrait-only character update. Full character CRUD and the final player-facing UI remain later tasks.
- The browser accepts up to 25 MiB and always strips metadata from PNG, JPEG, GIF and WebP. Above 3,000,000 original bytes it also compresses PNG (OxiPNG), JPEG (jpegtran) and GIF (Gifsicle) after stripping. WebP is never recompressed. The Cloudflare Worker does neither. It enforces 10,000,000 bytes per file, 8192 px maximum edge, 40 megapixels and a 1 GB per-player quota. D1 stores asset records and R2 stores binaries.
- Verify three WASM files under `dist/images/` with their loaders, the dedicated `gifsicle.worker.js`, `optimize.worker.js` and license files. Serve WASM as application/wasm. The Pages build needs no Emscripten installation. No new Cloudflare services, CPU processing, remote D1 migration or paid features are needed. Staging and real-device checks require separate deployment approval.
- A green typecheck/test CI run is not a substitute for the D1-backed integration test and the two-browser live test.

## Official references

- Wrangler D1 commands: https://developers.cloudflare.com/d1/cli-commands/
- D1 migrations: https://developers.cloudflare.com/d1/reference/migrations/
- Wrangler Pages commands: https://developers.cloudflare.com/workers/wrangler/commands/pages/

## 複数部屋の導入時の注意

- 本番反映は別承認。部屋一覧と復帰導線、部屋未所属時の画面が接続されるまで、0026に対応する退出・削除機能と定期削除を本番に入れない。
- 既存の退避と停止手順に従い、0023適用済みから0024、0025、0026の順で必要な段階まで適用し、対応するWorker、Pagesの順に更新する。0024でGoogleの未使用接続券は消えるため再取得する。Google連携件数、初期設定のロック、外部キー整合性を確認する。
- 0026ではCronの空きと既存設定を事前確認。毎日19時UTC（日本時間翌4時）に期限切れの最古の1部屋を処理する。RoomHubのアラームと保存内容の削除後にログとダイスを合計最大5,000件ずつ消し、残りは翌日以降に処理する。本人の画像は消さない。初回実行前に対象件数と期限を確認する。
- 部屋を抜けた人や複数所属の人がいる状態では、旧画面や単一部屋前提のWorkerに戻すと入室できない場合がある。異常時は定期削除を止め、利用を止めたまま互換性を確認する。D1復元は別途承認が必要。
