# colab_api

Vibe WorkからGoogle公式Colab MCPを安全に呼ぶための、薄いTypeScript proxy。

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

ProducerさんのPCをrunnerにしない。Colab CLI host、Neon、self-managed GCP VMも使わない。

## 現在の状態

- 2026-12-20にローカル実装を再構築した。環境リセットで失われた以前のソースの、byte単位の復元ではない。
- 最新のローカル結果: 93 tests合格、coverageはline 96.92% / branch 94.14% / function 97.83%、mutationは26/26殺害。
- Google公開MCP referenceの10工具と主要schemaをcontract testへ固定済み。
- 各工具のtop-level/nested引数をallowlistで検査し、未知のfieldは上流へ転送する前に拒否する。
- SSEのprogress notificationとterminal responseを分離し、要求したJSON-RPC idのresponseだけを返す。
- 単一bundle `api/mcp.ts` のdeterministic build、import、default handlerのpingまでローカルで確認済み。
- 再構築した38ファイルをGitHub `main`へpush済み。全ファイルのblob SHA-1とサイズがlocalと一致することを検収済みで、既存deploymentはReady/Productionを確認済み。
- 配置不足でも未対応methodへ405を返す修正と、配置済みGETのOrigin検査・CORS・監査を維持する回帰testを追加済み。
- **最新のGET 405修正はlocalだけであり、未push・未deploy。**
- **実Google OAuth、実`tools/list`、実Colab runtimeでは未検証。**
- 再構築環境に `tsc` がないため、型検査は未実行。Nodeのtype strippingとruntime testで確認している。

公開仕様: [Colab MCP reference](https://developers.google.com/colab/api/reference/mcp)、[execute_code](https://developers.google.com/colab/api/reference/mcp/tools_list/execute_code)。

## 既存deployの応答について

`https://colabapi.vercel.app/` のrootは、このproxyでは意図的にpageを持たないため404でよい。MCP endpointは `/api/mcp`。

2026-12-20の当初調査では `/api/mcp` も404だったが、再構築した実装のpushとdeployで解消済み。その後の既存deploymentでは、環境変数が未設定の状態で未認証 `GET /api/mcp` が500を返すことを確認した。

最新のlocal修正は、runtime初期化とrequest処理を分離する。配置不足でもGETなどの未対応methodは405、POST/OPTIONSはsecretなしの500を返す。配置成功時は従来通りHTTP entryへ通し、Origin検査、CORS、監査を維持する。

修正をpush/redeployした後は、Secrets未設定でも未認証 `GET /api/mcp` が405を返すことを最初の確認にする。POSTの500を解消するには、別ゲートでVercel Secretsを設定する。rootの404だけではdeploy成否を判断しない。

## 要件

- Node.js 22.23以降、23未満。Node標準のTypeScript type strippingを使う。
- runtime packageへの依存なし。package installは不要。
- Google Cloud projectでColab API/MCPとOAuthを設定済みであること。
- Vercel projectとVibe Custom MCP Connectorは、本人の明示承認後に設定する。

## 設定

`.env.example` の変数名をVercel Secretsへ登録する。実値をGit、Knowledge、チャット、監査ログへ置かない。

| 変数 | 既定 | 意味 |
| --- | --- | --- |
| `COLAB_API_TOKEN` | 必須 | VibeからproxyへのBearer token。長いrandom値を使う |
| `GOOGLE_CLIENT_ID` | 必須 | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | 必須 | Google OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | 必須 | Colab scopeを付与したrefresh token |
| `GOOGLE_PROJECT_ID` | 必須 | `x-goog-user-project` へ設定するproject |
| `GOOGLE_MCP_URL` | `https://colaboratory.googleapis.com/mcp` | 上流MCP endpoint。credential/queryなしのHTTPSのみ |
| `GOOGLE_MCP_PROTOCOL_VERSION` | `2026-07-28` | proxyがadvertiseするversion。実測前に互換性を偽装しない |
| `GOOGLE_MCP_TIMEOUT_MS` | `60000` | 上流待ち時間。1000〜600000 ms |
| `COLAB_ENABLE_WRITE` | `false` | write工具を明示的に有効化 |
| `COLAB_ALLOWED_VARIANTS` | `VARIANT_CPU` | runtime variant allowlist |
| `COLAB_MAX_CODE_BYTES` | `65536` | codeのUTF-8バイト上限 |
| `COLAB_MAX_BODY_BYTES` | `262144` | HTTP bodyのUTF-8バイト上限 |
| `ALLOWED_ORIGINS` | 空 | Origin allowlist。設定時は完全一致 |

OAuth scopeは最初 `https://www.googleapis.com/auth/colaboratory` のみを実測する。Drive、BigQuery、Cloud Storageなどへ権限を広げない。

## Buildと検査

```bash
node scripts/build.mjs
node --test test/*.test.ts
node --experimental-test-coverage \
  --test-coverage-include='src/**' \
  --test-coverage-lines=90 \
  --test-coverage-branches=90 \
  --test-coverage-functions=90 \
  --test test/*.test.ts
node scripts/mutation.mjs
```

`api/mcp.ts` は `src/` から生成する単一bundle。相対importの実行時解決に依存しない。sourceを変更したらbuildを再実行し、**`src/` と生成済み `api/mcp.ts` の両方をpushする**。Vercelでは生成済みのfunctionだけを使うため、静的出力 `public` を要求する `build`、`vercel-build`、`now-build` scriptは `package.json` に置かない。

検査は次を含む。

- fail-closedな配置、Bearer認証、Google refresh token cache。
- read/write allowlist、CPU既定、UUID、resource name、UTF-8長、未知引数の拒否。
- JSON-RPC、JSON/SSE、terminal responseのid一致。
- 再帰redaction、sanitized監査、HTTP/Vercel adapter。
- deterministic fuzz、深いnest、cycle、壊れたSSE、上流例外。
- 行・branch・関数coverage 90%以上と、targeted mutation score 70%以上。

## Vibe接続と運用

1. 本人が最新修正のpushを明示承認する。
2. `LICENSE` だけでなく、`api/mcp.ts`、`src/`、`scripts/`、`test/`、設定documentがrepoにあることを確認する。
3. 本人がredeployを明示承認する。
4. 未認証の `GET /api/mcp` が405になることを確認する。rootの404は正常。
5. 本人がVercel Secretsの設定を承認し、POSTの配置不足500を解消する。
6. `https://<project>.vercel.app/api/mcp` をVibe Custom MCP Connectorへ登録する。
7. `COLAB_API_TOKEN` をBearer tokenとして設定する。write関数は `Always allow` にしない。
8. 最初はread-onlyで `list_runtime_specs` と `list_runtimes` を実測する。
9. 本人が明示承認したCPU runtimeだけでcreate/session/execute/deleteを往復する。
10. CPU往復後にGPU allowlistを別判断する。

`execute_code` は `session` targetを基本とする。新規実行ごとに新しいUUIDの `executionId` を渡す。timeout後は同じ `session` と同じ `executionId` で同一callを再送し、再接続させる。上流は600秒でcallを切ってもcode自体は動き続けるため、Vercelの関数時間制限と `GOOGLE_MCP_TIMEOUT_MS` を実測する。

runtimeとsessionの削除は明示的な工具で行う。v0.1に自動janitorはない。

## セキュリティ境界

- VibeのBearer tokenをGoogleへ転送しない。
- Google access tokenはメモリ内だけで短期cacheし、同時refreshを1本にまとめる。
- `connectionInfo.token`、OAuth token、client secretなどを再帰的に除去する。
- code本文、token、connection info、環境変数値を監査ログへ記録しない。
- write工具は環境変数未設定時に全て拒否する。
- tools/callは検証済みのnameとargumentsだけを新しいrequestへ詰め、未知のparamを転送しない。
- 上流errorと例外messageをそのままVibeへ返さない。
- tools/listのpaginationとbatch JSON-RPCはv0.1では拒否する。

## 既知の制限

- 実Google認証とVibe protocol互換性は未実測。
- `tsc` による静的型検査は未実行。
- `execute_code` は画像やplotを返さない。stdout、stderr、result、executionErrorなどはterminal `structuredContent` を保持する。
- runtime file transferはv0.1では実装しない。
- `notifications/cancelled` の完全な透過は保証しない。
- Google側のquota、eligible spec、容量制限はアカウントに依存する。
- 長時間実行はVercelのplanと関数時間制限に依存する。
