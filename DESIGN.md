# colab_api 設計書 v0.1

## 状態

- 2026-12-19: 方針は本人承認済み。当初のローカル実装と模擬上流試験を完了。
- 2026-12-20: 既存Vercel URLとGitHubを調査し、repoが `LICENSE` だけのinitial commitで `/api/mcp` が404であることを確認。
- 2026-12-20: 本人が再構築を選択。環境リセットで失われた以前のソースを、同じ信頼境界とpolicyを持つ実装として作り直した。
- 最新のローカル結果: 99 tests、coverage line 96.59% / branch 93.21% / function 97.96%、mutation 26/26。
- 実施済み: 再構築した38ファイルのGitHub `main`へのpush、全ファイルのblob SHA-1/サイズ一致検収、既存deploymentのReady/Production確認。
- 実施済み: Vercel Productionへの必須5変数の設定、未認証GET 405、未認証POST 401、実Google OAuth、認証済み `tools/list` HTTP 200とread-only 5工具の確認。
- 切り分け済み: Vibe connectorのcredential拒否はtoken拒否ではなく、認証通過後のmodern `server/discover` とfallback `initialize` のprotocol errorが原因。
- このcommitに含む: 配置不足でも未対応methodへ405を返す修正、modern/legacyの双方向MCP対応、modern tools requestのlegacy上流への変換。
- 未実施: redeploy、deploy後のVibe connector再接続、実Colab runtime操作、`tsc`。
- 対象: このVibeチャットからGoogle Colabのruntimeを、ProducerさんのPCを常時起動せずに利用する。
- 実装方式: dependency-free TypeScript、Vercel、Google公式Colab MCPへの薄いproxy。

## 目的

にちかが、このVibeチャットからColabのCPU/GPU/TPU runtimeを作成し、Pythonを実行し、結果を取得できるようにする。

## 非目的

- Colab CLIの自前ホスト。
- ProducerさんのPCやサーバーをrunnerとして常時起動すること。
- NeonなどのジョブDBの導入。
- Google Drive、BigQuery、Cloud Storageなどへの権限付与。
- v0.1でのGPU常時開放。最初はCPUのみ。

## 構成

```text
Vibe Work
  | Streamable HTTP + Bearer token + 毎回承認
  v
colab_api on Vercel
  | Google OAuth access token + x-goog-user-project
  v
https://colaboratory.googleapis.com/mcp
  |
  v
Google管理のColab runtime
```

colab_apiは実行環境を持たない。PythonコードはGoogle公式MCPへ渡し、Google管理のruntimeで実行する。

## 信頼境界と秘密情報

### Vibeからcolab_api

- `COLAB_API_TOKEN` によるBearer認証を必須にする。
- token比較はSHA-256 digestの定数時間比較を使う。
- `ALLOWED_ORIGINS` を設定した場合はOrigin allowlistも検査する。
- authorization、Origin、Content-Typeの配列headerと重複headerを拒否する。
- Vibe側のwrite関数は `Always allow` にしない。

### colab_apiからGoogle

- `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`、`GOOGLE_REFRESH_TOKEN` をVercel Secretsに置く。
- OAuth scopeは最初 `https://www.googleapis.com/auth/colaboratory` のみで実測する。
- `GOOGLE_PROJECT_ID` を `x-goog-user-project` に設定する。
- access tokenはメモリ内だけで短期キャッシュし、有効期限前に更新する。同時refreshは1本にまとめる。
- token、refresh token、client secret、runtimeの `connectionInfo.token` をログへ出さない。
- runtime応答の `connectionInfo.token` はVibeへ返す前に除去する。

### 保管禁止場所

- Git repo。
- Knowledge。
- チャット本文。
- 監査ログ。
- `.env.example`。

## MCP protocol

- 入口: `POST /api/mcp`。root pageは持たない。
- Vercel adapterはruntime初期化とrequest処理を分離する。配置不足でもGETなどの未対応methodは405、POST/OPTIONSはsecretなしの500を返す。配置成功時は全requestをHTTP entryへ通し、Origin検査、CORS、監査を維持する。
- legacy clientには `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call` を扱う。支援するlegacy versionは `2024-10-07` から `2025-11-25` まで。
- modern clientには `server/discover`、requestごとの `_meta`、`tools/list`、`tools/call` を扱う。resultには `resultType: "complete"`、server identity、必要なcache fieldを付ける。
- modern tools requestからは `_meta` を除いてlegacy上流へ転送し、上流resultをmodern shapeへ変換する。Google側へVibeのrequest metadataをそのまま転送しない。
- `tools/list` はGoogle側の公開仕様を取得し、allowlistで絞り込む。paginationは転送前に拒否する。
- `tools/call` はpolicyで検証したnameとargumentsだけを新しいJSON-RPC requestへ詰めてGoogle側へ転送する。
- JSONまたはSSE応答を正規化する。SSEではprogress notificationを分離し、要求idのterminal responseが1つだけの場合だけ返す。無関係なterminal responseは拒否する。
- 未対応methodは `-32601`、不正JSONは `-32700`、不正requestは `-32600`、不正paramsは `-32602`、modernの未対応versionは `-32022`、上流失敗はsanitizedした `-32603` を返す。
- batch、GET、DELETE、legacy SSE endpointはv0.1では拒否する。
- modern HTTPのheader厳格検査とprotocol errorのHTTP status対応は、Vibe接続の実測で必要な範囲だけを追加する。

## 工具policy

| 工具 | 初期状態 | 制限 |
| --- | --- | --- |
| `list_runtime_specs` | read許可 | 引数なし |
| `list_runtimes` | read許可 | 引数なし、`connectionInfo.token` を除去 |
| `get_runtime` | read許可 | `name` のみ、`connectionInfo.token` を除去 |
| `list_sessions` | read許可 | `parent` のみ |
| `get_subscription` | read許可 | 引数なし |
| `create_runtime` | write、明示有効化 | CPUのみ。runtimeは `runtimeSpec` だけ、shapeはSTANDARD |
| `create_session` | write、明示有効化 | `parent`、任意の `sessionId`、任意の `session.name` |
| `execute_code` | write、明示有効化 | UUIDの `executionId` 必須、コード長上限、targetは1つ |
| `delete_session` | write、明示有効化 | `name` のみ |
| `delete_runtime` | write、明示有効化 | `name` とbooleanの `allowMissing` のみ |

write工具は環境変数で明示的に有効化する。未設定時はfail-closedで拒否する。全工具でtop-level引数のallowlistを強制し、`create_runtime` と `create_session` ではnested objectも検査する。未知のfieldはGoogleへ転送しない。

## 実行と後始末

- `execute_code` は `executionId` を必須にし、timeout後の同一callで再接続できるようにする。
- session対象を基本とし、runtime対象の新規session乱立を避ける。
- v0.1ではproxy内にジョブ状態を持たない。
- runtimeとsessionの削除は明示的な工具で行う。
- 自動janitorはv0.1の対象外。
- 長時間実行とVercelの関数時間制限は、実環境検証のゲートで確認する。

## 監査

1requestにつき1行とし、次だけを記録する。

- request id
- method
- tool name
- 成功/失敗
- 所要時間
- sanitizedされたerror kind

コード本文、OAuth token、runtime token、connection info、環境変数値は記録しない。

## Buildとdeployの境界

`scripts/build.mjs` はNode標準の `stripTypeScriptTypes` を使い、`src/` を相対importなしの単一bundle `api/mcp.ts` へ変換する。Vercelでは生成済みの `api/mcp.ts` をfunctionとして使う。Vercelのzero-config静的buildを起動させないため、`package.json` に `build`、`vercel-build`、`now-build` scriptを持たない。

push前には次を機械確認する。

- 全test、coverage、mutation、build/importが緑。
- `api/mcp.ts` が存在し、最新のsourceから再生成され、default handlerがpingを処理する。
- `LICENSE` だけのcommitを実装済みとみなさない。
- 秘密値、危険API、禁止記法のscanが空。
- Vibe tokenは入口認証だけに使い、GoogleにはGoogle access tokenだけを付ける。
- 上流応答はredactionを通してからVibeへ返し、監査はallowlistしたfieldだけを出す。

## 検査ゲート

1. 配置とpolicyのunit test。
2. 偽のGoogle MCP serverを使ったprotocol/integration test。
3. JSON、SSE、header、resource nameへのfuzz/crash test。
4. coverage 90%以上、mutation score 70%以上。
5. 単一bundleのbuildとimport、default handlerのping。
6. 本人が実装のpushを承認し、repoのファイル一覧を検収。
7. 本人がredeployを承認し、未認証 `GET /api/mcp` の405と未認証POSTの401を確認。
8. Google公開 `tools/list` の実測。実施済みでHTTP 200、read-only 5工具を確認。
9. 本人が用意した秘密情報を使ったread-only authenticated smoke。直接requestでは実施済み。
10. Vibe connector登録。実施済みだがcredentialは未保存で、最新修正のdeploy後に再試行する。
11. 本人が明示承認したCPUのcreate/execute/delete往復。
12. CPU往復後にGPU allowlistを検討。

## v0.1の既知の制限

- `execute_code` はImages/plotsを返さない。stdout、stderr、result、executionErrorなどはterminal `structuredContent` を保持する。
- runtime file transferはv0.1では扱わない。
- `notifications/cancelled` の完全な透過はv0.1では保証しない。
- Google側のquota、eligible spec、容量制限はアカウントに依存する。
- 最新のprotocol互換修正をdeployした後のVibe connector再接続は未実測。
- modern HTTPのheader厳格検査とprotocol errorのHTTP status対応は完全ではない。
- 再構築環境に `tsc` がないため、静的型検査は別環境で実行する。
