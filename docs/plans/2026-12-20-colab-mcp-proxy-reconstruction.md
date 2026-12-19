# colab_api MCP proxy 再構築計画

## 背景

2026-12-20に `https://colabapi.vercel.app/` と `/api/mcp` が404であることを確認した。GitHub `sh-sunfaded/colab_api` の `main` は `LICENSE` だけのinitial commitで、proxy本体がなかった。以前のローカル実装も環境リセットで失われていた。

本人が「実装を再構築する」を選択した。これは以前のソースのbyte単位の復元ではなく、公式referenceと確定済みpolicyに基づく再実装。

## 方針

- Google公式Colab MCPへの薄いproxyを作る。
- ProducerさんのPC、Colab CLI、Neonを使わない。
- TypeScriptはconstアロー関数とtype中心にする。
- `any`、`as`、非null断言、空catch、`Date.now` を使わない。
- 時刻、乱数、fetchを注入可能にする。
- 各taskはRED-GREEN-REFACTORで進める。
- pushとredeployは別の明示承認ゲートとし、再構築の選択だけで実行しない。

## Task 1: 配置と基礎policyを再構築

- `src/config.ts`、`src/jsonrpc.ts`、`src/policy.ts`、`src/redact.ts`、`src/audit.ts`。
- RED: 必須配置、10工具、未知引数、UUID、resource name、cycle、監査fieldのtestを先に書き、module不在のREDを確認。
- GREEN: 31 tests合格。

## Task 2: Google OAuthとSSEを再構築

- `src/auth.ts`、`src/google.ts`。
- RED: token cache、同時refresh、secret-safe error、terminal id、timeoutのtestを先に書き、module不在のREDを確認。
- GREEN: 14 tests合格。

## Task 3: MCP methodを再構築

- `src/mcp.ts`。
- RED: initialize、ping、tools/list、tools/call、pagination、redaction、上流失敗のtestを先に書き、module不在のREDを確認。
- GREEN: 16 tests合格。tools/callは検証済み引数だけを新しいrequestへ詰める。

## Task 4: HTTP/Vercel入口を再構築

- `src/entry.ts`、`src/runtime.ts`、`src/vercel.ts`。
- RED: Bearer、配列header、Origin、body上限、監査、parsed body、配置不足のtestを先に書き、module不在のREDを確認。
- GREEN: HTTP 9 tests、runtime 2 tests、Vercel 6 tests合格。

## Task 5: 単一bundleを再構築

- `scripts/build.mjs`、生成物 `api/mcp.ts`。
- RED: build script不在でbuild testをRED確認。
- GREEN: 相対importなし、deterministic build、import、default handlerのpingまで合格。

## Task 6: contract/fuzz/crashと品質gate

- 公式referenceの10工具と主要schemaをcontract testへ固定。
- deterministic fuzz、深い構造、cycle、巨大header、上流例外を追加。
- 結果: 91 tests合格、coverage line 96.71% / branch 93.83% / function 97.75%、mutation 25/25殺害。
- `tsc` は環境にないため未実行。これを型検査済みとは記録しない。

## Task 7: push前検収と手動gate

- 本人の明示承認後にのみpush。
- push前に `LICENSE` だけでなく `api/mcp.ts`、`src/`、`scripts/`、`test/`、documentが含まれることを確認。
- 本人の明示承認後にのみVercel redeploy。
- 未認証 `GET /api/mcp` が405になることを確認。rootの404は正常。
- Vercel SecretsとVibe connector登録も本人gate。
- read-onlyの実Google `tools/list`、次に本人承認したCPU往復。GPUは別判断。

## Task 8: Vercel静的buildの誤起動を修復

- 実deploymentのerror: `No Output Directory named "public" found after the Build completed`。proxyのbuild自体は成功していた。
- RED: `build`、`vercel-build`、`now-build` scriptを禁じる回帰testを追加し、既存の `build` scriptで失敗することを確認。
- GREEN: `package.json` から `build` scriptだけを削除。91 tests、coverage、mutation 25/25が緑。
- Vercelではcommit済みの `api/mcp.ts` をfunctionとして使い、静的出力は作らない。実deploymentは修復のpush承認待ち。

## Task 9: 配置不足時のGET 500を405へ修復

- 既存deploymentはReady/Productionだが、Vercel環境変数が未設定で、未認証 `GET /api/mcp` が500だった。localの空配置でも同じresponseを再現。
- RED: 配置不足のGETが405を返すtestを追加し、既存adapterの500で失敗することを確認。
- GREEN: runtime初期化とrequest処理を分離。初期化失敗時はPOST/OPTIONSだけ500、GETなどの未対応methodは405にする。
- 回帰test: 配置済みGETもHTTP entryへ通し、許可外Originの403、許可OriginのCORS、`origin_denied`/`method_not_allowed` の監査を維持することを確認。
- 最新結果: 93 tests合格、coverage line 96.92% / branch 94.14% / function 97.83%、mutation 26/26殺害。deterministic buildとsecret/危険pattern scanも緑。
- 最新修正のpushとredeployは未承認。

## 現在の状態

- 実施済み: 再構築した38ファイルのGitHub `main`へのpushと、全ファイルのblob SHA-1/サイズ一致検収、既存deploymentのReady/Production確認。
- ローカル実施済み: 配置不足時のGET 405修復と回帰test。この最新差分のpushは未承認。

## 現在の未実施
- 最新修正のpushとVercel redeploy、Vercel Secrets。
- Vibe Custom MCP Connector登録。
- 実Google OAuth、実`tools/list`、実Colab実行。
- `tsc` による静的型検査。
