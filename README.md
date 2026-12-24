# Swim Coach

React + Vite + Firebase + Gemini API 的游泳影片與數據分析工具。

正式網站：

- GitHub Pages: https://molson0411.github.io/swim-coach/
- API Proxy: https://swim-coach-main.vercel.app

## 專案架構

- `src/`：React 前端。
- `src/firebase.ts`：Firebase 初始化、Google 登入、Firestore 操作。
- `firebase-applet-config.ts`：Firebase Web app fallback config，目前指向 `swimcoach-e7ddf`。
- `src/services/gemini.ts`：前端呼叫自己的 API proxy，不直接碰 Gemini API key。
- `api/analyze.ts`：Vercel Serverless Function，負責呼叫 Gemini 分析。
- `api/files/start-upload.ts`：Vercel Serverless Function，建立 Firebase Storage Signed URL，前端用 PUT 直傳影片。
- `server/`：本機或 Node host 可用的 Express API proxy。
- `.github/workflows/deploy.yml`：GitHub Pages 自動部署流程。

## 本機環境

需求：

- Node.js 22+
- npm
- Firebase 專案已啟用 Authentication / Google provider
- Vercel 專案已設定 `GEMINI_API_KEY`
- GitHub repo secret 已設定 `VITE_API_BASE_URL`

安裝：

```bash
npm install
```

本機前端：

```bash
npm run dev
```

本機 API proxy：

```bash
npm run dev:api
```

檢查與建置：

```bash
npm run lint
npm run build
```

## Firebase 設定

Firebase fallback 設定集中在 `firebase-applet-config.ts`，正式 build 會優先讀取 `VITE_FIREBASE_*` 環境變數。

目前使用的專案：

```json
{
  "projectId": "swimcoach-e7ddf",
  "authDomain": "swimcoach-e7ddf.firebaseapp.com",
  "storageBucket": "swimcoach-e7ddf.firebasestorage.app",
  "messagingSenderId": "833013843721",
  "appId": "1:833013843721:web:d7021aac45f8072f4e75d8",
  "measurementId": "G-SYHBXVMDFR",
  "firestoreDatabaseId": "(default)"
}
```

注意事項：

- Google 登入正式站使用 `signInWithRedirect`，比較適合 GitHub Pages 與手機瀏覽器。
- Firebase Console > Authentication > Settings > Authorized domains 需要加入 `molson0411.github.io`。
- 本機測試時需要加入 `localhost`；若使用 `127.0.0.1`，程式會自動切回 `localhost`。
- Firebase Console > Authentication > Sign-in method 需要啟用 Google provider。

## Gemini API Proxy

前端不能直接放 `GEMINI_API_KEY`。目前架構是：

1. 前端呼叫 `VITE_API_BASE_URL` 指向的後端。
2. Vercel API route 從環境變數讀取 `GEMINI_API_KEY`。
3. 後端呼叫 Gemini API。
4. 前端只接收分析結果。

Vercel 環境變數：

```text
GEMINI_API_KEY=你的 Gemini API key
FIREBASE_PROJECT_ID=Firebase project id
FIREBASE_CLIENT_EMAIL=Firebase service account client email
FIREBASE_PRIVATE_KEY=Firebase service account private key，需保留 \n 換行字元
```

GitHub Repository Secret：

```text
VITE_API_BASE_URL=https://swim-coach-main.vercel.app
```

GitHub Actions build 時會把 `VITE_API_BASE_URL` 注入 Vite 前端 bundle。

## 1GB 影片上傳流程

Vercel Serverless Function 有 payload 與執行時間限制，不適合接收或轉發大型影片。專案採用 Signed URL Direct Upload：

目前流程：

1. 使用者在前端選擇影片。
2. 前端檢查檔案型別必須是 `video/*`，大小不可超過 1GB，並確認使用者 `freeCredits > 0`。
3. 前端帶 Firebase ID token 呼叫 `/api/files/start-upload`，只送 `fileName`、`contentType`、`size`，不送影片實體。
4. 後端驗證 Firebase ID token 與額度後，使用 Firebase Admin SDK 對 Firebase Storage 產生 15 分鐘有效的 V4 Signed URL。
5. 前端使用原生 `fetch` 搭配 `PUT`，將影片檔案直接上傳到 Signed URL。
6. 前端取得 `storagePath` 後呼叫 `/api/analyze`，把 Storage path、mime type、文字描述與項目送給後端。
7. 後端驗證 Firebase ID token，使用 Firestore transaction 先扣 `freeCredits - 1`，再呼叫 Gemini；若 Gemini 失敗則補回 1 點。

這樣可以避免：

- 前端把大影片轉成 base64 造成記憶體暴增。
- Vercel API route 收到或轉發超大 request body。
- Gemini API key 暴露在前端。

重要限制：

- Firebase Storage Signed URL 解決的是「大檔上傳」問題。
- Gemini Developer API 的影片模型輸入仍需要 Gemini Files API 的 `file_uri`，不能直接把私人 Firebase Storage path 當成影片內容。
- 若要讓 Gemini 實際讀取 Firebase Storage 影片，建議下一階段新增 Cloud Run / Cloud Functions 背景工作者，從 Storage 事件觸發後把影片匯入 Gemini Files API，或改用 Vertex AI + GCS URI。

## GitHub Pages 部署

部署 workflow：`.github/workflows/deploy.yml`

觸發方式：

- push 到 `main`
- 手動執行 `workflow_dispatch`

部署流程：

1. Checkout repo。
2. 安裝 Node.js 22。
3. 執行 `npm ci`。
4. 執行 `npm run lint`。
5. 執行 `npm run build`，並注入 `VITE_API_BASE_URL`。
6. 上傳 `dist/`。
7. 部署到 GitHub Pages。

正式網址：

```text
https://molson0411.github.io/swim-coach/
```

## Vercel 部署

Vercel 負責 API proxy：

- `/api/analyze`
- `/api/files/start-upload`

必要設定：

1. Vercel project 連到此 GitHub repo，或手動用 Vercel CLI 部署。
2. 在 Vercel Project Settings > Environment Variables 加入 `GEMINI_API_KEY`。
3. 設定 Firebase Admin SDK 用的 service account。建議使用單一 JSON 環境變數：

```text
FIREBASE_SERVICE_ACCOUNT={"type":"service_account",...}
FIREBASE_STORAGE_BUCKET=swimcoach-e7ddf.firebasestorage.app
```

也可以改用三個拆開的環境變數：

```text
FIREBASE_PROJECT_ID=swimcoach-e7ddf
FIREBASE_CLIENT_EMAIL=...
FIREBASE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n
FIREBASE_STORAGE_BUCKET=swimcoach-e7ddf.firebasestorage.app
```

4. Production deployment 完成後，API base URL 設為：

```text
https://swim-coach-main.vercel.app
```

快速測試 API：

```bash
curl -X POST https://swim-coach-main.vercel.app/api/analyze \
  -H "Authorization: Bearer <Firebase_ID_Token>" \
  -H "Content-Type: application/json" \
  -d "{\"mode\":\"B\",\"inputs\":{\"raceEntries\":[{\"event\":\"50 free\",\"time\":\"30\",\"poolLength\":\"50\"}]}}"
```

## Firebase Storage CORS

前端使用 Signed URL 直接 PUT 到 Firebase Storage 時，Storage bucket 必須允許網站來源做 CORS request。本專案已提供 `cors.json`：

```json
[
  {
    "origin": [
      "https://molson0411.github.io",
      "http://localhost:3000",
      "http://127.0.0.1:3000"
    ],
    "method": ["PUT", "OPTIONS"],
    "responseHeader": [
      "Content-Type",
      "x-goog-resumable"
    ],
    "maxAgeSeconds": 3600
  }
]
```

設定步驟：

1. 安裝或開啟 Google Cloud CLI。
2. 登入：

```bash
gcloud auth login
```

3. 切換專案：

```bash
gcloud config set project swimcoach-e7ddf
```

4. 套用 CORS 到 Firebase Storage bucket：

```bash
gcloud storage buckets update gs://swimcoach-e7ddf.firebasestorage.app --cors-file=cors.json
```

若你的 bucket 實際名稱是舊格式，請改用：

```bash
gcloud storage buckets update gs://swimcoach-e7ddf.appspot.com --cors-file=cors.json
```

5. 檢查設定：

```bash
gcloud storage buckets describe gs://swimcoach-e7ddf.firebasestorage.app --format="default(cors_config)"
```

舊版 `gsutil` 也可以使用：

```bash
gsutil cors set cors.json gs://swimcoach-e7ddf.firebasestorage.app
gsutil cors get gs://swimcoach-e7ddf.firebasestorage.app
```

## 常用操作紀錄

## Codex 工作紀錄規則

- 之後每次完成重要修改、部署、排錯或決策，都要同步記錄在本 README。
- 同一份紀錄也要同步到 Obsidian：`Projects/Swim Coach.md`。
- 紀錄內容應包含日期、修改重點、驗證結果，以及仍需追蹤的事項。

### 2026-05-01：Chunked Upload 與 Firestore Quota

- 新增 `/api/files/upload-chunk`，前端改用 4MB chunk 透過 Vercel 轉發到 Gemini resumable upload URL，每個 chunk 最多重試 3 次。
- `/api/analyze`、`/api/files/start-upload`、`/api/files/upload-chunk` 都必須帶 `Authorization: Bearer <Firebase_ID_Token>`。
- 新增 Firebase Admin 初始化，`FIREBASE_PRIVATE_KEY` 會以 `.replace(/\\n/g, "\n")` 修復 Vercel 環境變數換行。
- 使用者登入時若沒有 `users/{uid}` 文件，會建立 `freeCredits: 5`；前端上傳或分析前會先檢查額度。
- `/api/analyze` 會用 Firestore transaction 先扣 1 點，Gemini 失敗時補回 1 點。
- 已執行 `npm run lint` 與 `npm run build`；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-01：GitHub Pages Build 注入 Firebase Secrets

- `.github/workflows/deploy.yml` 的 `Build site` 步驟已加入 `VITE_FIREBASE_*` env 對應 GitHub Actions secrets。
- 保留既有 `VITE_API_BASE_URL`，讓 GitHub Pages build 同時取得 API proxy 與 Firebase 前端設定。

### 2026-05-01：修復 Firebase Config JSON 與環境變數讀取

- `firebase-applet-config.ts` 只輸出 fallback config，不在此檔初始化 Firebase。
- `src/firebase.ts` 會優先讀取 `import.meta.env.VITE_FIREBASE_*`，讓 GitHub Actions build 可注入 Firebase 設定。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-01：防止 Firebase API key 誤用 Gemini key

- 修復正式站出現 `identitytoolkit.googleapis.com ... key=GEMINI_API_KEY` 的登入錯誤。
- `src/firebase.ts` 會拒絕空值、`GEMINI_API_KEY` 或不像 Firebase Web API key 的 `VITE_FIREBASE_API_KEY`，並 fallback 到 `firebase-applet-config.ts`。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-01：修復 Identity Toolkit API restrictions 登入錯誤

- 修復 `auth/requests-to-this-api-identitytoolkit-method-google.cloud.identitytoolkit.v1.projectconfigservice.getprojectconfig-are-blocked`。
- 因 Gemini key 也可能是 `AIza` 開頭，`src/firebase.ts` 現在只有在 `VITE_FIREBASE_PROJECT_ID`、`VITE_FIREBASE_AUTH_DOMAIN`、`VITE_FIREBASE_APP_ID`、`VITE_FIREBASE_MESSAGING_SENDER_ID` 全部符合目前 Firebase 專案時，才採用 `VITE_FIREBASE_API_KEY`。
- 若 env config 不完整或疑似錯誤，會直接使用 `firebase-applet-config.ts` 的 Firebase Web fallback key。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：修復 Google 登入後 UI 狀態不更新

- `App.tsx` 會先建立 `onAuthStateChanged` 監聽器，偵測到 Firebase user 時立即 `setUser` 並標記 auth ready。
- `getRedirectResult` 回來時也會直接更新 React user state，避免 redirect 後仍顯示 LOGIN。
- 登入流程改為優先 `signInWithPopup`，只有 popup 被瀏覽器擋住或環境不支援時才 fallback 到 redirect。
- `src/firebase.ts` 登入前會設定 `browserLocalPersistence`，讓重新整理或 redirect 後仍保留 Auth 狀態。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：修復 Vercel API CORS 預檢

- 新增 `api/cors.ts` 共用 CORS helper。
- `/api/files/start-upload`、`/api/files/upload-chunk`、`/api/analyze` 都會回傳 `Access-Control-Allow-Origin`，允許 `https://molson0411.github.io`。
- CORS 預檢 `OPTIONS` 會在驗證 Firebase token 前回 `204`。
- 允許方法：`GET,POST,PUT,DELETE,OPTIONS`。
- 允許 headers：`Authorization,Content-Type,X-Requested-With,X-Upload-Url,X-Upload-Offset,X-Upload-Command`。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：補強 Vercel 平台層 CORS Headers

- `vercel.json` 已新增 `/api/(.*)` 全域 headers，讓 Vercel 在平台層為所有 API 回傳 CORS headers。
- API 內 `OPTIONS` 預檢回應由 `204` 改為 `200`，並在驗證 Firebase token 前直接結束。
- 允許來源：`https://molson0411.github.io`。
- 允許方法：`GET, OPTIONS, PATCH, DELETE, POST, PUT`。
- 允許 headers：`Authorization, Content-Type, X-Requested-With, X-Upload-Url, X-Upload-Offset, X-Upload-Command`。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：強化 start-upload OPTIONS 預檢回應

- `/api/files/start-upload` 現在於 handler 最頂端明確攔截 `OPTIONS`，直接回傳 HTTP `200` 與 CORS headers。
- `vercel.json` 的 API headers source 改為 `/api/:path*`，提高 Vercel 平台層套用 headers 的相容性。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：強化 start-upload 500 錯誤診斷

- `/api/files/start-upload` 主要邏輯已包在最外層 `try...catch`。
- catch 會輸出 `console.error("API Crash Error:", error)`，並回傳 JSON：`message`、`error`、`name`，方便從瀏覽器與 Vercel logs 看見真正原因。
- `lib/firebase-admin.ts` 會明確列出缺少的 Firebase Admin env：`FIREBASE_PROJECT_ID`、`FIREBASE_CLIENT_EMAIL`、`FIREBASE_PRIVATE_KEY`，也支援單一 `FIREBASE_SERVICE_ACCOUNT` JSON。
- `FIREBASE_PRIVATE_KEY` 與 `FIREBASE_SERVICE_ACCOUNT.private_key` 都會處理 `.replace(/\\n/g, "\n")`。
- 已執行 `npm run lint` 與 `npm run build` 通過；build 需在沙盒外執行以避開 Windows/OneDrive `spawn EPERM`。

### 2026-05-02：改為 Firebase Storage Signed URL 直傳

- 移除 `/api/files/upload-chunk`，避免 Vercel Serverless Function 接收或轉發影片 chunk。
- `/api/files/start-upload` 現在只接收 `fileName`、`contentType`、`size`，並用 Firebase Admin SDK 產生 Firebase Storage V4 signed PUT URL。
- 前端 `uploadVideoForAnalysis` 會直接 `PUT` 影片到 signed URL，完成後回傳 `storagePath` 與 bucket。
- 新增 `cors.json`，用於設定 Firebase Storage bucket CORS，允許 GitHub Pages 與 localhost 直接 PUT。
- `api/cors.ts` 移除舊 chunk proxy 專用 headers：`X-Upload-Url`、`X-Upload-Offset`、`X-Upload-Command`。

更新 Firebase config 後：

```bash
npm run lint
npm run build
git add firebase-applet-config.ts
git commit -m "Update Firebase web app config"
git push origin main
```

更新前端或 API 後：

```bash
npm run lint
npm run build
git add .
git commit -m "描述這次修改"
git push origin main
```

查看 GitHub Actions：

```bash
gh run list --repo Molson0411/swim-coach --limit 5
gh run watch <run-id> --repo Molson0411/swim-coach --exit-status
```

## 排錯

Google 登入顯示 unauthorized domain：

- 確認 Firebase Console 的 Authorized domains 有加入目前網域。
- 正式站應加入 `molson0411.github.io`。
- 本機應加入 `localhost`。
- 確認 `firebase-applet-config.ts` 的 `projectId` 是 `swimcoach-e7ddf`。

Google 登入顯示 API key 或 project mismatch：

- 確認 `apiKey`、`appId`、`messagingSenderId` 都來自同一個 Firebase Web app。
- 修改後要重新 push，等 GitHub Pages 部署完成。
- 瀏覽器可強制重新整理，避免讀到舊 bundle。

影片分析失敗：

- 確認 Vercel 有設定 `GEMINI_API_KEY`。
- 確認 GitHub secret `VITE_API_BASE_URL` 指向 Vercel API。
- 確認影片小於 1GB 且 mime type 是 `video/*`。
- 可先測 `/api/analyze`，確認 API proxy 正常。

本機 `npm run build` 出現 Windows `Access is denied`：

- 此工作區曾遇到 OneDrive/Windows 權限導致 npm shim 或 esbuild 子程序被擋。
- 可直接使用專案內 Node 執行檢查：

```powershell
& '.tools\node-v22.15.0-win-x64\node.exe' node_modules\typescript\bin\tsc --noEmit
& '.tools\node-v22.15.0-win-x64\node.exe' node_modules\vite\bin\vite.js build
```

## .gitignore 原則

不要提交：

- `node_modules/`
- `dist/`
- `.env`、`.env.*`
- log、cache、暫存檔
- 本機工具目錄 `.tools/`
- Firebase emulator/debug 產物

可以提交：

- `.env.example`
- `firebase-applet-config.ts`，Firebase Web fallback config 會被前端使用，不是 Gemini API key。

## 2026-05-02 Firebase Admin Private Key Update

- Confirmed Firebase Admin initialization in `lib/firebase-admin.ts`.
- Updated `FIREBASE_PRIVATE_KEY` handling to use `process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n')` so Vercel escaped newlines are converted back to real newlines.
- Confirmed `FIREBASE_SERVICE_ACCOUNT.private_key` also keeps newline replacement handling.
- Verification: `npm.cmd run lint` passed.

## 2026-05-02 Firebase Storage CORS Auto Setup

Added `scripts/set-firebase-cors.ts` and the npm command:

```bash
npm run setup-cors
```

The script reads Firebase Admin credentials from either:

```text
FIREBASE_SERVICE_ACCOUNT={"type":"service_account",...}
```

or:

```text
FIREBASE_PROJECT_ID=swimcoach-e7ddf
FIREBASE_CLIENT_EMAIL=...
FIREBASE_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n
FIREBASE_STORAGE_BUCKET=swimcoach-e7ddf.firebasestorage.app
```

It writes this CORS rule to the Firebase Storage bucket:

```json
[
  {
    "origin": ["*"],
    "method": ["GET", "PUT", "POST", "DELETE", "OPTIONS"],
    "responseHeader": [
      "Content-Type",
      "Authorization",
      "Content-Length",
      "User-Agent",
      "x-goog-resumable"
    ],
    "maxAgeSeconds": 3600
  }
]
```

Local execution:

```powershell
npm run setup-cors
```

If local `.env` does not contain the Firebase Admin credentials, copy the same values from Vercel Project Settings > Environment Variables into a local `.env` file first. Do not commit `.env`.

## 2026-05-03 Gemini Files API Upload Architecture

影片上傳與 AI 分析流程已從 Vercel inline payload 改為 Gemini Files API，避開 Vercel request body 約 18MB 的限制。

### Current Data Flow

1. 前端仍透過 `/api/files/start-upload` 取得 Firebase Storage V4 Signed URL。
2. 前端用 `PUT` 將大型 `video/*` 檔案直接上傳到 Firebase Storage，不經過 Vercel request body。
3. 前端把 `storagePath`、`bucket`、`mimeType` 傳給 `/api/analyze`。
4. `/api/analyze` 使用 Firebase Admin 從 Firebase Storage 下載影片到 Vercel `/tmp`。
5. 後端使用官方 `@google/genai` 的 `ai.files.upload()` 將影片上傳到 Gemini Files API。
6. 後端等待 Gemini File 狀態變成 `ACTIVE`，取得 `file.uri`。
7. 後端用 `createPartFromUri(file.uri, mimeType)` 呼叫 Gemini 模型，要求回傳 JSON 結構化游泳分析。
8. 分析完成或失敗後，`finally` 會呼叫 `ai.files.delete({ name })` 刪除 Gemini 暫存影片；本機 `/tmp` 檔也會清掉。

### Official Packages

本專案目前已安裝需要的官方套件：

```bash
npm install @google/genai firebase-admin
```

- `@google/genai`: Google 官方 Gemini SDK；Files API 使用 `GoogleGenAI`, `ai.files.upload`, `ai.files.get`, `ai.files.delete`, `createPartFromUri`。
- `firebase-admin`: 後端讀取 Firebase Storage 物件。
- 不需要安裝 `@google/generative-ai/server`；目前官方文件使用的是 `@google/genai`。

### Runtime Environment

Vercel 需設定：

```text
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-2.5-flash
FIREBASE_SERVICE_ACCOUNT={"type":"service_account",...}
FIREBASE_STORAGE_BUCKET=swimcoach-e7ddf.firebasestorage.app
```

`GEMINI_MODEL` 可用環境變數覆蓋；目前 `/api/analyze.ts` 預設為穩定且支援影片輸入的 `gemini-2.5-flash`，並會清除環境變數前後空白與外層引號。

### Replacement File

完整可替換邏輯已落在：

```text
api/analyze.ts
```

驗證結果：

```bash
npm.cmd run lint
```

已通過 TypeScript 檢查。

官方參考：

- https://ai.google.dev/gemini-api/docs/files
- https://ai.google.dev/api/files

## 2026-05-04 Gemini 2.0 Model 404 Fix

- Google paid project migration exposed a Gemini API 404: `models/gemini-2.0-flash` is no longer available to new users.
- `api/analyze.ts` now defaults to the stable video-capable `gemini-2.5-flash`.
- `GEMINI_MODEL=gemini-2.5-pro`, `pro`, `highest`, or `high` can be used when higher-accuracy analysis is required.
- Deprecated or unsupported `GEMINI_MODEL` values now log a warning and fall back to `gemini-2.5-flash`, so a stale Vercel environment variable will not keep calling Gemini 2.0.
- `.env.example` documents the optional `GEMINI_MODEL=gemini-2.5-flash` setting.
- Verification: `npm.cmd run lint` was blocked by the local Node v24 / OneDrive `ERR_INVALID_PACKAGE_CONFIG` issue; direct typecheck with the bundled Node 22 command passed: `& '.tools\node-v22.15.0-win-x64\node.exe' node_modules\typescript\bin\tsc --noEmit`.

## 2026-05-05 UI/UX and Olympic Coach Prompt Update

- Updated the frontend visual system to a minimalist professional sports-tech style.
- Global colors now use Primary Dark `#303036`, Accent Blue `#30BCED`, and a very light page background.
- Global typography now uses Google Fonts `Noto Sans TC`; heading font utilities are mapped back to Noto Sans TC for a consistent Traditional Chinese interface.
- Rounded buttons, segmented tabs, mode cards, and analysis controls were tightened toward rounded-full / rounded-2xl styling.
- The Start AI Analysis button is hidden during analysis and replaced with a blue spinner, animated progress bar, and rotating reassurance messages:
  - `正在提取關鍵影格...`
  - `正在進行生物力學比對...`
  - `正在生成技術診斷報告...`
- Updated the Mode A Gemini prompt in `api/analyze.ts` to the Olympic-level swimming biomechanics coach prompt, focused on body alignment, drag, catch, propulsion, rhythm, coordination, and targeted drills.
- Preserved the Firebase Storage -> Gemini Files API upload flow and Gemini temporary file cleanup.
- Restored model selection fallback to `gemini-2.5-flash`, with `gemini-2.5-pro` aliases for high/pro/highest settings and warning fallback for unsupported `GEMINI_MODEL` values.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/OneDrive `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-05 Training Calendar and Mode B CSS Logic

- Added a Training Calendar view to the history page, extending the existing analysis history list.
- Calendar styling follows the sports-tech palette: text uses `#303036`, record markers use `#30BCED`, and today's date uses a solid `#30BCED` background with white text.
- Added mock records for the current month so the calendar can be previewed before real Firestore history exists.
- Dates with records now show a blue dot; clicking a marked date opens a rounded slide-over summary panel with mode, stroke, event, and core diagnosis text.
- Slide-over entries backed by saved Firestore reports can still jump into the full report view; mock entries are preview-only.
- Updated the Mode B prompt in `api/analyze.ts` with a CSS calculation instruction: when two or more distance/time results are available, Gemini must calculate CSS, convert it to pace per 100m, and avoid mixing CSS with SWOLF/DPS when stroke count is missing.
- Preserved the existing API request handling, Gemini model resolution, Firebase/Gemini Files API flow, and response shape.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/OneDrive `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-06 Admin Review Dashboard

- Added a hidden admin review dashboard route in `src/App.tsx`.
- Supported routes: `/admin/reviews` and `#/admin/reviews` for static hosting preview compatibility.
- The dashboard uses mock review data with video thumbnail placeholders, analysis time, stroke, event, AI core conclusion, and review status.
- Each review card includes `Approve` and `Revise` actions. Approve marks the local mock item as precise; Revise opens a rounded modal for coach correction text.
- Added an implementation comment defining planned Firestore fields on `reports/{reportId}`:
  - `status: "pending" | "approved" | "revised"`
  - `adminFeedback: string | null`
- Visual design follows the existing sports-tech palette: `#303036` for text/borders, `#30BCED` for important actions, white/light-gray surfaces, and large rounded corners.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/OneDrive `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-06 Firestore Review Loop Integration

- `/api/analyze.ts` now writes every successful Gemini analysis result to Firestore collection `analysis_reports`.
- Each `analysis_reports` document contains exactly:
  - `createdAt`: Firebase Admin server timestamp
  - `strokeType`: detected stroke or `unknown`
  - `aiReport`: raw Gemini JSON report
  - `status`: default `pending`
  - `adminFeedback`: default `null`
- `/admin/reviews` now reads real Firestore `analysis_reports` data instead of mock review data.
- Admin dashboard query orders by `createdAt` descending, then client-sorts pending items to the top.
- Approve updates `status` to `approved`.
- Revise updates `status` to `revised` and writes the modal text to `adminFeedback`.
- `firestore.rules` now allows only admins to read/update `analysis_reports`; client create/delete are blocked, and updates are restricted to `status` and `adminFeedback`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/OneDrive `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-07 Firebase Storage Video Playback Flow

- Exported the Firebase Storage instance from `src/firebase.ts`.
- Updated frontend video upload flow in `src/services/gemini.ts` to upload videos directly to Firebase Storage under `uploads/{uid}/...` with the Firebase Storage SDK.
- After upload, the frontend now calls `getDownloadURL()` and passes `videoUrl` into `/api/analyze`.
- `/api/analyze.ts` now stores `videoUrl` with each Firestore `analysis_reports` document alongside `createdAt`, `strokeType`, `aiReport`, `status`, and `adminFeedback`.
- `/admin/reviews` now reads `videoUrl` and renders an HTML5 `<video controls>` player in each review card when a video URL exists.
- `firestore.rules` now includes `videoUrl` in the `analysis_reports` schema and keeps it immutable from admin review updates.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/OneDrive `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-07 videoUrl Null Write Fix

- Updated `src/services/gemini.ts` so Firebase Storage upload resolves with the completed `UploadTaskSnapshot`, then calls `getDownloadURL(uploadSnapshot.ref)`.
- Added browser console logs after the Firebase Storage download URL is generated and before `/api/analyze` is called with `videoUrl`.
- Added a frontend guard so requests with `videoStoragePath` cannot be sent to `/api/analyze` without a non-empty `videoUrl`.
- Updated `api/analyze.ts` to validate that Mode A uploaded-video requests include `videoUrl`; missing values now return HTTP `400` instead of writing `null`.
- Added a backend console log immediately before writing `analysis_reports` so Vercel logs show the exact `videoUrl` being persisted.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-08 Analyze API Debug Hardening

- Added an entry confirmation log at the top of both `api/analyze.ts` and the local Express `/api/analyze` route in `server/index.ts`.
- Standardized fatal backend logging with `console.error("[後端重大錯誤] 執行失敗:", error)` and guaranteed HTTP `500` JSON responses so the frontend does not stay pending indefinitely.
- Wrapped Firestore RAG prompt construction and Gemini `generateContent` calls in explicit `try...catch` blocks in `api/analyze.ts`.
- Added a 180-second API timeout guard around analysis execution in both Vercel and local Express analyze handlers.
- Updated local Express CORS to allow the `Authorization` header used by Firebase ID token requests.
- Wrapped local `server/gemini.ts` Gemini analysis execution in `try...catch` so failures are logged and propagated to the route-level `500` handler.
- Commit pushed to GitHub main: `0a1fb1f Harden analyze API error handling`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-08 Frontend Upload Trace Logs

- Added explicit trace logs to `handleFileChange` and `handleAnalyze` in `src/App.tsx` so DevTools shows button clicks, selected file state, Firebase upload start, download URL, `/api/analyze` call, API result, and personal report history writes.
- Added `console.warn("[前端阻斷] ...")` before early exits for missing mode, missing Mode A event, invalid Mode B race entries, non-video file selection, and no-video Mode A analysis.
- Wrapped `uploadVideoForAnalysis` in `src/services/gemini.ts` with `try...catch` and `console.error("[前端上傳錯誤]:", error)` so Firebase Storage failures are visible instead of silently disappearing.
- Added service-level logs for selected file state, Firebase Storage upload start, download URL retrieval, and `/api/analyze` preparation.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-08 Gemini Video Payload Binding Fix

- Updated `api/analyze.ts` so Mode A can stage video content from `videoUrl` when a Firebase Storage path is unavailable, downloading the URL to `/tmp` and uploading it through Gemini Files API before calling `generateContent`.
- Preserved the existing Firebase Storage path flow; `videoStoragePath` remains the preferred server-side source, while `videoUrl` now works as a fallback source for Gemini video parts.
- Added the requested backend trace log immediately before the Gemini call: `console.log("[後端追蹤] 準備送出的分析請求，是否包含影片:", !!videoUrl, "影片網址:", videoUrl)`.
- Updated local `server/gemini.ts` to accept `videoUrl`, download it, and attach it as an inline video part for local API testing.
- Updated prompt video-state text so `videoUrl` is reported as a received video source instead of falling through to "no video".
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-08 RAG Retrieval Restore

- Confirmed `api/analyze.ts` still injects Firestore coach feedback into Gemini `systemInstruction`, then strengthened the lookup with `console.log("[RAG 檢索前] 目前前端傳入的查詢泳姿為:", normalizedStrokeType)` and `.trim()` normalization before the `where("strokeType", "==", ...)` query.
- Updated `resolveRequestedStrokeType` to canonicalize explicit `strokeType` values and include `inputs.strokeType` in Mode A candidate parsing.
- Restored full RAG retrieval in local `server/gemini.ts`, including Firestore `analysis_reports` query by `strokeType`, `createdAt desc`, `limit(10)`, non-empty `adminFeedback` filtering, and top-3 coach feedback prompt injection.
- Local and Vercel paths now both log `[RAG System] 成功注入 X 筆教練歷史紀錄` after RAG prompt construction.
- RAG guidance is placed before the base system instruction so coach history remains the highest-priority instruction sent to Gemini.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-08 RAG Stroke Mapping

- Added a backend stroke mapping table in both `api/analyze.ts` and `server/gemini.ts` so canonical AI/frontend labels map to the Firestore coach-history labels.
- Mappings include `freestyle/free/front crawl -> 自由式`, `breaststroke/breast -> 蛙式`, `backstroke/back -> 仰式`, `butterfly/fly -> 蝶式`, and `medley/im/individual medley -> 混合式`.
- Firestore RAG lookups now map the parsed stroke before `where("strokeType", "==", mappedStrokeType)`.
- Updated RAG debug logging to show both values: `原始輸入：[freestyle]，映射後查詢：[自由式]`.
- Verification: `npm.cmd run lint` passed.

## 2026-05-08 analysis_reports Soft Delete

- Changed new `analysis_reports` writes to use visibility `status: "active"` and review workflow `reviewStatus: "pending"`.
- Added Admin SDK status update API at `/api/reports/[id]/status` plus a matching local Express route at `/api/reports/:id/status`; allowed statuses are `active`, `deleted`, and `archived`.
- Updated RAG Firestore queries in `api/analyze.ts` and `server/gemini.ts` to include `where("status", "==", "active")`, so hidden reports no longer enter coach-feedback retrieval.
- Updated `/admin/reviews` to query only active reports and added a `刪除/隱藏` button that calls the status API with `newStatus: "deleted"`.
- Moved admin review actions to `reviewStatus` so `Approve` / `Revise` no longer overwrite visibility status.
- Updated `firestore.rules` schema for `status`, `reviewStatus`, optional `updatedAt`, and admin review updates.
- Added comments noting Firestore composite indexes must be updated for `status + strokeType + createdAt` RAG queries and `status + createdAt` admin list queries.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed outside the sandbox after the known Windows/esbuild `spawn EPERM` issue appeared inside the sandbox.

## 2026-05-13 Frontend Brand UI and Monthly Records Filter

- Updated Tailwind theme colors so the primary brand color is `#2D3047` and the hover accent is `#93B7BE`, while preserving the Source Han Sans / Noto Sans TC font stack.
- Added global tactile feedback for buttons, links, role-button elements, and cursor-pointer interactive controls with hover lift, shadow, active scale, and pointer cursor behavior.
- Reworked primary circular icons and major action buttons to use dark brand backgrounds, white icons/text, and the light brand hover state.
- Added `selectedMonth` state and a month dropdown to the My Records / Analysis History page.
- Added Firestore month filtering with `where("createdAt", ">=", startOfMonth)` and `where("createdAt", "<=", endOfMonth)` using `Timestamp.fromDate(...)`.
- Added a separate records listener to build month options from the current month plus months that already contain user reports.
- Added the empty state text `該月份尚無分析紀錄` when the selected month has no history.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Target Tracking Prompt Injection

- Added a Mode A `目標鎖定` card under the video upload area with `startTime`, `endTime`, and `targetDescription` inputs.
- Updated the frontend `/api/analyze` payload so optional target tracking fields are sent with uploaded-video analysis requests.
- Updated `api/analyze.ts` and local `server/gemini.ts` to accept the optional tracking fields without breaking older clients.
- Added dynamic Gemini system instruction injection after RAG coach history and before the base system instruction, forcing analysis to focus only on the requested time segment and described swimmer.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 AI Timeline Tags and Playback Controls

- Added a strict Gemini system instruction requiring video-specific observations to include timestamps in `[MM:SS]` format.
- Mirrored the timestamp instruction in both `api/analyze.ts` and local `server/gemini.ts`.
- Added a Mode A report video player driven by `videoRef`, using the uploaded Firebase Storage `videoUrl`.
- Added playback speed controls for `1x`, `0.5x`, and `0.25x` with the dark brand color and light hover accent.
- Added a regex-based frontend parser that turns `[MM:SS]` text inside report fields into clickable time-tag buttons.
- Added `handleSeek` so clicking a time tag seeks the report video to the target second and starts playback automatically.
- Personal `reports` writes now include `videoUrl` so future history entries can reopen with synced playback.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Report Privacy Alert and Timestamp Parser Polish

- Added a report-page info alert explaining that uploaded videos are auto-destroyed after 24 hours while AI diagnosis and coach guidance records are preserved.
- Replaced the prior timestamp renderer with `parseTextWithTimestamps(text, onSeek)` using `/\[(\d{2}:\d{2})\]/g`.
- Updated timestamp buttons to use explicit brand colors `#93B7BE` and `#2D3047`, rounded corners, and tactile hover/active feedback.
- Kept timestamp rendering wired across diagnosis, advice, metrics, training plan, growth advice, and missing-data text.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode B Strict Event and Lap Grid Refactor

- Replaced Mode B `commonEvents` and custom event input with a strict event dropdown covering freestyle, butterfly, backstroke, breaststroke, and medley distances.
- Added event-distance parsing and dynamic lap calculation from selected event distance and pool length.
- Changed Mode B `splits` and `strokeCounts` from single strings to per-lap `string[]` state, reset whenever event or pool length changes.
- Replaced the single split/stroke-count inputs with a responsive per-lap input grid.
- Payload formatting now sends `splits` and `strokeCounts` as `number[]`, with empty lap values converted to `0`.
- Updated frontend service and backend/local Gemini input formatting to read per-lap arrays.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode B Personal Science Coach Report

- Strengthened Mode B Gemini prompts in `api/analyze.ts` and `server/gemini.ts` so race entries include per-lap `splits` and `strokeCounts`, and the AI must act as a senior swim coach.
- Required Mode B JSON to include `performanceMetrics` (`swolf`, `dps`, `css`, `finaPoints`, `analysis`) and `trainingPlan` (`warmup`, `drills`, `mainSet`, `coolDown`), while mirroring metrics into the legacy `metrics` field for compatibility.
- Normalized Mode B API results before saving, so personal Firestore `reports` documents keep both the new `performanceMetrics` data and legacy `metrics` data.
- Updated the report page to render Mode B SWOLF, DPS, CSS, and FINA Points in a professional data row, followed by a scientific training-plan grid with Warmup, Drills, highlighted Main Set, and Cool Down cards.
- Updated admin/history summaries to prefer `performanceMetrics.analysis` when available.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Cross-Mode Mode A to Mode B Planning Link

- Added a Mode B pre-analysis lookup for the user's latest Mode A report in personal Firestore `reports`, with the current `history` state as a fallback.
- Extracted Mode A `findings` into `historicalFindings` and sent them through the frontend `analyzeSwim` payload.
- Updated `api/analyze.ts` and `server/gemini.ts` so Mode B prompts require `trainingPlan.drills` to prioritize corrective drills for historical Mode A flaws and append `(Ref: Mode A)` to linked drills.
- Added report UI rendering that removes `(Ref: Mode A)` from visible drill text and replaces it with the badge `動作診斷連動建議`.
- Preserved the raw `(Ref: Mode A)` marker in saved `trainingPlan.drills` data so Firestore history keeps the linkage metadata.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode B Fluid Dynamics Prompt Upgrade

- Added a dedicated `MODE_B_SPORTS_SCIENCE_PROMPT` to both `api/analyze.ts` and `server/gemini.ts`.
- Injected the full fluid-dynamics baseline covering total drag, pressure drag, wave drag, frontal projection area, DPS, stroke rate, and active drag.
- Added the advanced drill mapping matrix for freestyle, backstroke, breaststroke, and butterfly, requiring `(Ref: Mode A)` markers when historical Mode A flaws drive the prescription.
- Clarified that the system's `efficiencyAnalysis` should be written into `performanceMetrics.analysis` to preserve the existing JSON schema.
- Confirmed `historicalFindings` remains formatted and passed directly into the Mode B Gemini prompt.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode B 41-Point Technical Evaluation Matrix

- Added `MODE_B_TECHNICAL_EVALUATION_PROMPT` to both `api/analyze.ts` and `server/gemini.ts`.
- Injected the full four-stroke micro technical evaluation standard with 41 checkpoints: freestyle 11, backstroke 10, breaststroke 10, and butterfly 10.
- Instructed Mode B analysis to compare athlete data against the standard movement models when producing `performanceMetrics.analysis` and `growthAdvice`.
- Preserved the existing JSON output schema, fluid-dynamics prompt, advanced drill mapping, and `historicalFindings` linkage rules.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Gemini JSON Sanitization

- Replaced direct Gemini `JSON.parse(stripCodeFence(text))` calls with `parseGeminiJsonResponse(text)` in both `api/analyze.ts` and `server/gemini.ts`.
- Sanitization now removes Markdown fences, extracts the first `{` through the last `}`, and parses only that JSON block.
- Parse failures now log the raw Gemini response and sanitized response before throwing a clear frontend-facing error.
- This fixes failures such as `Unexpected non-whitespace character after JSON` when Gemini returns extra prose around the JSON object.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode B Athlete Profile Calibration

- Added an Athlete Profile modal in `App.tsx` that intercepts first-time Mode B entry until gender and birth date are provided.
- Added `athleteProfile` state with `gender` and `birthDate`, plus a required Male/Female dropdown and date input.
- Mode B analysis payloads now send `athleteProfile` through `src/services/gemini.ts` to `/api/analyze`.
- Added demographic calibration prompts in `api/analyze.ts` and `server/gemini.ts` so FINA Points use gender-specific base times and age-aware physiology guidance.
- Personal Firestore `reports` writes now preserve the Mode B `athleteProfile` used for the analysis.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Athlete Profile Cloud Persistence

- Added Firestore profile sync in `App.tsx`: after auth resolves, the app reads `users/{uid}` and hydrates local `athleteProfile` from cloud `gender` and `birthDate`.
- New users without profile data are guided into the Athlete Profile modal, while returning users with cloud data are not interrupted.
- Added modal loading and saving states, including a spinner while cloud profile data is being fetched.
- Reworked `Save & Continue` to persist profile changes with `setDoc(..., { merge: true })`, show `泳者檔案已更新`, and only proceed to Mode B when the modal was opened from the Mode B entry.
- Added a Header `Edit Profile` icon button next to History and Logout so users can edit their cloud-backed profile anytime.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-13 Mode A Quota and Mode B Soft Paywall

- Extended `AthleteProfile` with `modeAUsage: { count, month }` and hydrate it from `users/{uid}` alongside gender and birth date.
- Added a free-plan Mode A quota of 3 diagnoses per month, including automatic month reset and Firestore `modeAUsage` sync.
- Mode A now blocks free users after the monthly limit and opens the paywall modal; successful analyses increment usage only after the API returns.
- Added a small Mode A form hint showing `本月剩餘免費診斷次數：X / 3` for free users.
- Added a Mode B soft paywall: performance metrics remain visible, while the full scientific training plan is blurred and covered for free users.
- Added a paywall modal and a training-plan overlay with a lock icon, `升級 Pro 版解鎖完整科學課表`, and an `升級 Pro` button.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Gemini Generation Config Hardening

- Added `maxOutputTokens: 8192` alongside `responseMimeType: "application/json"` in both `api/analyze.ts` and `server/gemini.ts`.
- Kept official JSON mode enabled for the SDK and local REST Gemini calls.
- Simplified Gemini response parsing to direct JSON-mode parsing after minimal code-fence cleanup.
- Parse failures now log `Raw Gemini Response:` before throwing a clear backend error.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Gemini Response Schema and Safe Parse

- Added `ANALYSIS_REPORT_RESPONSE_SCHEMA` to both `api/analyze.ts` and `server/gemini.ts`.
- Gemini generation config now includes `responseSchema` in addition to JSON mode and `maxOutputTokens: 8192`, requiring `performanceMetrics`, `trainingPlan`, `growthAdvice`, and `missingData`.
- Replaced direct JSON parsing with `safeParseJSON(rawText)`, which strips Markdown fences, extracts the JSON object block, and sanitizes problematic control characters.
- Parse failures now print the full bounded raw response with `--- RAW GEMINI RESPONSE START/END ---`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Cross-Mode Data Sync and Guardrails

- Verified Mode B preloads the latest personal Mode A report from Firestore `reports` with `uid`, `mode === "A"`, `orderBy("createdAt", "desc")`, and `limit(1)`.
- Refined Mode A finding extraction so `historicalFindings` carries concise defect labels instead of long combined diagnosis prose.
- Injected `【歷史動作診斷紀錄】` into both `api/analyze.ts` and `server/gemini.ts` Mode B prompts when historical findings exist.
- Added cross-mode instructions requiring Mode B efficiency analysis to connect race data with historical defects, and requiring linked corrective drills to carry `(Ref: Mode A)`.
- Added anti-hallucination and tag-isolation constraints: Mode B must not invent video timestamps, and `(Ref: Mode A)` may appear only in `trainingPlan.drills`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode B Stroke-Scoped History Lookup

- Added `extractStrokeFromEvent` in `App.tsx` to derive `自由式`, `蛙式`, `仰式`, or `蝶式` from the selected Mode B race event.
- Updated the latest Mode A Firestore lookup to include `where("stroke", "==", extractedStroke)` so freestyle analysis cannot reuse breaststroke history.
- Applied the same stroke filter to the local `history` fallback lookup.
- Added `whitespace-pre-wrap` to the Mode B `Efficiency Analysis` and shared `Coach's Growth Advice` text containers so AI paragraph breaks render correctly.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 2026 World Aquatics FINA Base Times

- Read the official 2026 World Aquatics LCM male and female point-scoring PDFs from the desktop.
- Extracted the 1000-point base-time rows for the requested freestyle, backstroke, breaststroke, butterfly, and individual medley events.
- Converted all `MM:SS.xx` values into floating-point seconds and created `utils/finaBaseTimes.ts`.
- Double-checked the extraction by validating the raw 1000-point PDF rows and column indices before writing constants.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode B Efficiency Metrics Graceful Degradation

- Upgraded `api/analyze.ts` Mode B with server-side SWOLF, DPS, CSS, and total-time calculation helpers.
- Added `hasCompleteData` detection for complete per-lap `splits` and `strokeCounts`; incomplete data now leaves SWOLF, DPS, and CSS as `null` instead of throwing.
- Injected biomechanics and physiology theory into the Mode B prompt, including Active Drag, FSA, SR/DPS balance, SWOLF, DPS, and CSS interpretation.
- Added the required allowed-blank guardrail so incomplete lap data appends the standardized insufficient-data message and prevents hallucinated efficiency metrics.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Markdown Report Rendering and FINA Guardrails

- Added a safe React markdown-like renderer for report text, supporting `**bold**`, bullet lists, paragraph whitespace, and existing `[MM:SS]` timestamp seek buttons without `dangerouslySetInnerHTML`.
- Applied the renderer to Mode B `Efficiency Analysis` and shared `Coach's Growth Advice` blocks.
- Added `utils/timeParser.ts` with `parseTimeToSeconds`, supporting both raw seconds and `MM:SS.xx` style race times.
- Updated `api/analyze.ts` to batch-calculate FINA Points for every Mode B race entry before calling Gemini, using the 2026 World Aquatics LCM base-time constants.
- Injected a strict prompt block that forbids Gemini from recalculating or inventing FINA Points and requires direct use of backend-provided values.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode B Profile Gender Data Flow

- Expanded the frontend `/api/analyze` payload to include normalized `gender` (`Male` or `Female`) and derived `age` alongside `athleteProfile`.
- Added an `AnalyzeApiError` class so frontend code can detect backend error codes such as `MISSING_PROFILE_DATA`.
- Updated `api/analyze.ts` to read top-level `gender` and `age`, merge them into normalized inputs, and validate Mode B gender before Gemini or FINA calculation runs.
- Added a dedicated `MISSING_PROFILE_DATA` response with the required profile-completion message when gender is missing or invalid.
- Frontend catch handling now opens the Athlete Profile modal when this backend guard is triggered.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode B Report Highlighting Cleanup

- Removed the hard-coded insufficient-data sentence that was previously appended to `performanceMetrics.analysis`.
- Kept the defensive nulling behavior for missing SWOLF, DPS, and CSS inputs, but now asks Gemini to describe limitations naturally.
- Added `MODE_B_HIGHLIGHTING_PROMPT` to require Markdown `**bold**` emphasis for real core data, biomechanics terms, and key conclusions.
- Added an evidence-first constraint so highlighted numbers must come from user input, backend calculations, or history, never invented values.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode A Input Readability Polish

- Updated the Mode A event input and action-description textareas with dark translucent `bg-[#0f172a]/70` surfaces and `backdrop-blur-md`.
- Added `border-slate-600/50`, `p-3`, and `rounded-xl` to separate form fields from busy backgrounds.
- Improved readability with `text-slate-100`, `placeholder-slate-400`, `text-base`, and `font-medium`.
- Added mint focus feedback with `focus:border-[#d5f4d8]` and `focus:ring-1 focus:ring-[#d5f4d8]`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-14 Mode A Firebase Storage Upload UI

- Confirmed `src/firebase.ts` exports the Firebase Storage instance via `getStorage(app)`.
- Extended `uploadVideoForAnalysis` with upload progress callbacks and changed the Storage path to `analysis_videos/{uid}/{timestamp}_{fileName}`.
- Added Mode A upload state in `App.tsx`: `videoFile`, `uploadProgress`, `videoUrl`, `isUploading`, and uploaded file metadata.
- Mode A now uploads immediately after file selection, displays a progress bar and percentage, and shows an upload-complete badge once `downloadURL` is available.
- Analysis requests and Firestore `reports` writes now reuse the uploaded `videoUrl` instead of re-uploading the file.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-18 ECPay Payment Migration

- Added `api/payment/checkout.ts` to create ECPay All-in-One Credit orders, generate `CheckMacValue`, and persist pending orders in Firestore.
- Added `api/payment/webhook.ts` to verify ECPay webhook `CheckMacValue`, mark successful orders as paid, and unlock `users/{uid}.subscriptionPlan = "pro"`.
- Added shared ECPay helpers for ordered parameter hashing, URL encoding, SHA256 upper-case checksum generation, and form-urlencoded webhook body normalization.
- Added frontend `startEcpayCheckout` service that requests checkout params and auto-submits a hidden form to the official ECPay cashier page.
- Updated the Pro paywall button to start the ECPay checkout flow instead of local-only modal close behavior.
- Documented required ECPay server environment variables in `.env.example`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-18 ECPay Spec Alignment

- Aligned the checkout payload with the requested ECPay PWA flow: frontend sends `uid`, backend fixes the Pro plan internally.
- Set the Pro checkout amount to `300`.
- Locked the default checkout action to the ECPay stage cashier URL: `https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5`.
- Kept `MerchantTradeNo`, `MerchantTradeDate`, required All-in-One parameters, and SHA256 upper-case `CheckMacValue` generation in the backend.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-18 Local Payment API Port Fix

- Updated the ECPay checkout frontend service to use `http://localhost:3001` as the local development API fallback instead of calling the Vite frontend origin.
- Changed the Express API default port to `3001` and aligned the Vite `/api` proxy fallback with the same backend port.
- Updated `.env.example` so local `VITE_API_BASE_URL` points to `http://localhost:3001`.
- Confirmed the existing backend CORS middleware allows `http://localhost:3000` and other localhost origins through the current localhost regex allow-list.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-18 Local ECPay Route Mount Fix

- Mounted the existing ECPay checkout handler on the local Express server at `POST /api/payment/checkout`, fixing the `404 Not Found` from `http://localhost:3001/api/payment/checkout`.
- Mounted the ECPay webhook handler at `/api/payment/webhook` for local parity with the deployed API structure.
- Added `express.urlencoded({ extended: false })` so form-urlencoded ECPay webhook payloads can be parsed by the local Node.js server.
- Added an entry log for checkout requests: `成功接收到結帳請求:`.
- Kept the frontend checkout request pointed at `http://localhost:3001/api/payment/checkout` so the client and Express server ports match.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-18 ECPay Webhook Firestore Write Hardening

- Added step-by-step webhook logs for received `RtnCode`, `CustomField1` uid, missing checksum, checksum mismatch, and successful Pro unlocks.
- Changed webhook user subscription updates to `set(..., { merge: true })` using Firebase Admin SDK so missing fields/documents are created instead of failing on `update`.
- Removed the hard stop when `payment_orders/{MerchantTradeNo}` does not already exist; valid paid webhooks now still unlock `users/{uid}.subscriptionPlan`.
- Wrapped Firestore writes in a nested `try...catch` so valid ECPay notifications still respond with `1|OK` even if database writes fail and log `[Webhook Firebase 寫入失敗]:`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-19 ECPay Order Result Redirect

- Added `OrderResultURL` to the ECPay checkout parameter payload so users are redirected back to the frontend after payment completion.
- Defaulted the local redirect target to `http://localhost:3000`, with `ECPAY_ORDER_RESULT_URL` available for environment-specific override.
- Because `OrderResultURL` is inserted before `generateCheckMacValue`, it is included in the ECPay dictionary ordering and SHA256 checksum calculation.
- Confirmed the frontend hidden form submits every returned checkout parameter through `Object.entries(params)`, so `OrderResultURL` is rendered as a hidden input automatically.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-19 ECPay Browser POST Redirect Relay

- Changed checkout `OrderResultURL` to point at the backend relay route: `http://localhost:3001/api/payment/order-result`.
- Added `POST /api/payment/order-result` to the local Express server so ECPay browser POST redirects are accepted by the backend instead of Vite.
- The relay route logs `[支付導回]` and responds with HTTP 302 to `http://localhost:3000`, converting the browser flow back into a frontend GET navigation.
- Added `ECPAY_ORDER_RESULT_FRONTEND_URL` to `.env.example` for future production frontend redirect configuration.
- `OrderResultURL` remains part of the checkout params before `generateCheckMacValue`, so it is included in checksum signing and submitted through the existing hidden form.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-19 Realtime Pro Entitlement UI

- Replaced the one-time `getDoc(users/{uid})` profile load in `App.tsx` with a Firestore `onSnapshot` listener so subscription changes from the ECPay webhook update the UI without a page refresh.
- Added cleanup for both `onAuthStateChanged` and the nested user document snapshot listener to prevent stale listeners after logout or account changes.
- Created `src/components/common/ProBadge.tsx` as a pill-shaped neon yellow-green `PRO` badge.
- Displayed `ProBadge` beside the athlete display name whenever `subscriptionPlan === "pro"`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-19 Realtime User Snapshot Debug Logs

- Added browser console logs inside the Firestore `onSnapshot(users/{uid})` callback to print every received user document payload.
- Logs now include `[實時監聽觸發] 收到最新使用者資料:` and `[實時監聽觸發] 目前的訂閱方案為:` so Pro entitlement updates can be traced from Firestore into React state.
- Added a missing-document log: `[實時監聽觸發] 找不到該使用者的文件`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-19 ECPay Webhook Admin Write Refactor

- Refactored `api/payment/webhook.ts` so verified paid ECPay notifications write directly to `users/{CustomField1}` through the Firebase Admin Firestore client.
- Forced successful payments to set `subscriptionPlan: "pro"` with `set(..., { merge: true })`, ensuring the field is created or overwritten even when the user document already exists with partial data.
- Added explicit logs for Firebase Admin initialization, upgrade preparation, successful Firestore writes, missing UID, and write failures.
- Changed paid-notification write failures to return `0|Error` with HTTP 500 so Firestore permission/configuration failures are visible instead of being swallowed.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-20 Vercel and GitHub Pages Payment Deployment Prep

- Updated ECPay checkout URL generation so `ReturnURL` reads `ECPAY_RETURN_URL` first and falls back to a local/ngrok-style webhook URL.
- Kept `OrderResultURL` environment-driven through `ECPAY_ORDER_RESULT_URL`, with the local relay route fallback at `http://localhost:3001/api/payment/order-result`.
- Updated the browser POST relay in `server/index.ts` to resolve its redirect target from `ECPAY_ORDER_RESULT_FRONTEND_URL` before falling back to `http://localhost:3000`.
- Changed the frontend checkout API client to use `VITE_API_BASE_URL` for deployed GitHub Pages builds, with `http://localhost:3001` only as the Vite dev fallback.
- Added `.env.production.example` covering Vercel backend secrets and GitHub Pages build variables.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-20 Production Checkout API URL Guard

- Hardened `src/services/payment.ts` so the checkout fetch always uses the resolved API base URL instead of any hard-coded checkout endpoint.
- Added a runtime resolver that uses `VITE_API_BASE_URL` first, allows `http://localhost:3001` only when the current browser page is also local, and blocks localhost API URLs on deployed GitHub Pages.
- Added a clear production error when `VITE_API_BASE_URL` is missing or misconfigured for the deployed checkout flow.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.

## 2026-05-20 Multi-Origin CORS Hardening

- Updated `api/cors.ts` so Vercel Serverless handlers parse `ALLOWED_ORIGINS` as a comma-separated allow-list and dynamically echo the matching request origin.
- Kept `https://molson0411.github.io` as the default fallback origin when `ALLOWED_ORIGINS` is not configured.
- Updated the local Express CORS middleware in `server/index.ts` to use the same multi-origin parsing while preserving localhost, `127.0.0.1`, and LAN development origins.
- Strengthened OPTIONS preflight responses with `GET,OPTIONS,PATCH,DELETE,POST,PUT`, `Authorization,Content-Type,X-Requested-With`, `Vary: Origin`, and `Access-Control-Max-Age`.
- Verification: `npm.cmd run lint` passed. `npm.cmd run build` passed.


## 2026-12-21 Bug Fixes and PMC13625447 Vision-Language Kinematic Profiling

### 網站問題修復
- **多網域 CORS 與 API Base URL 修復**：
  - `api/cors.ts` 與 `server/index.ts` 將 `https://swim-coach-five.vercel.app`、`https://swim-coach-main.vercel.app`、`https://swim-coach.vercel.app` 與 `https://molson0411.github.io` 納入預設白名單，並改為「合併」`ALLOWED_ORIGINS` 環境變數而非覆蓋預設清單。
  - 統一 `api/analyze.ts`、`api/files/start-upload.ts`、`api/reports/[id]/status.ts` 共用 `api/cors.ts`。
  - 新增 `src/services/apiBase.ts`：當網站部署於 `*.vercel.app` 且 `VITE_API_BASE_URL` 指向舊的 `*.vercel.app` 網域或未設定時，自動改用同網域 `/api/...`，徹底解決跨網域 `OPTIONS` 預檢被擋的 `Failed to fetch` 問題。
- **Vercel `/admin/reviews` SPA 路由修復**：移除 `vercel.json` 內衝突的單一來源 CORS 標頭，並新增非 `/api/` 路徑 rewrite 至 `/index.html`。
- **模式 A 上傳與預覽修復**：
  - `<input type="file">` 補齊 `accept="video/mp4,video/quicktime,video/webm,video/*"`，新增 200MB 前端大小限制與 `URL.revokeObjectURL` 釋放。
  - 修正 `<video controls>` 包覆於點擊上傳容器內的冒泡問題，改由獨立「更換影片」按鈕觸發檔案選擇器。
  - 將「上傳影片」標示與前端檢核改為必填，上傳失敗不再以無影片狀態硬呼叫 `/api/analyze`。
- **生理檔案彈窗陷阱修復**：`AthleteProfileModal` 新增右上角關閉（X）與「稍後設定」按鈕；移除登入後自動強制彈窗；未登入點擊模式 B 改以 Toast 提示登入。
- **報告顯示、Markdown 與 UI 優化**：
  - 新增 `index.html` 正確中文 `<title>`（`SwimFlow AI｜AI 游泳動作診斷與科學訓練系統`）與 `lang="zh-Hant"`。
  - 模式 A 報告補回 `impression`（核心診斷結論）；移除 `finding.analysis` 與中文練習標題的強制 `uppercase`。
  - 模式 A / B 報告、行事曆摘要與後台 `AdminReviewDashboard` 全面改用 `RichReportText` 安全渲染 `**bold**` 與條列式 Markdown。
  - 報告 ID 改為確定性雜湊（或真實 Firestore ID 前 6 碼），並修正 `Mode A` 與 `ID:` 間距。
  - `missingData` 後端與前端皆轉為繁體中文說明。
  - 移除行事曆硬編碼英文 Mock 資料；`Coach Connect` 的 Instagram 與 Email 改為可點擊連結；頁尾 `Methodology`、`Expert Database`、`Privacy` 改為可開啟說明彈窗。
  - `AdminReviewDashboard` 影片改用 `preload="none"` 避免同時預載造成 `net::ERR_ABORTED`。
  - 修復 `lib/firebase-admin.ts` UTF-8 亂碼錯誤訊息；`src/services/gemini.ts` 管理員狀態更新 API 與 Pro/Admin 免扣額度檢查分離。
  - 寫入 Firestore `reports` 前遞迴移除 `undefined` 欄位，避免巢狀物件報錯。

### PMC13625447 論文技術整合
- 新增 `utils/kinematics.ts` 運動學計算引擎：
  - Eq. 6：**4 點泳池平面 Homography 透視轉換**（8×8 DLT 高斯消去法）。
  - Eq. 7：**瞬時速度計算** $V_t = \sqrt{(X_t-X_{t-1})^2+(Y_t-Y_{t-1})^2} / \Delta t$。
  - Eq. 8：**EMA 指數移動平均平滑** $\bar{V}_t = \gamma V_t + (1-\gamma)\bar{V}_{t-1}$。
  - 支援固定鏡頭 4 點標定、移動鏡頭快速距離標記，以及模式 B 多趟分段自動轉換。
  - 序列化輸出 `[KINEMATIC_STREAM]` 結構化特徵供 LLM 判讀速度衰減 $\Delta V$ 與划水週期漂移 $\Delta T$。
- 新增 `src/components/KinematicProfilerPanel.tsx`（模式 A 選填 2D 泳池標定與階段標記工具）與 `src/components/KinematicReportSection.tsx`（Recharts `Vt` vs `V̄t` 雙線速度曲線圖、指標卡、階段／配速／疲勞三維診斷與水花遮擋備註）。
- 更新 `api/analyze.ts` 與 `server/gemini.ts`：加入 `kinematicDiagnostics` schema、抗水花遮擋「頭－軀幹結構軸線錨定」提示詞、出發／穩態／轉身階段切分與序列化運動學診斷。
- 更新 `cors.json` 加入 `https://swim-coach-five.vercel.app` 等來源。

### 後續穩定度與介面微調（同日第二版）
- 將 `api/analyze.ts` 與 `server/gemini.ts` 的 `responseSchema` 拆分為 `MODE_A_RESPONSE_SCHEMA` 與 `MODE_B_RESPONSE_SCHEMA`，將 `kinematicDiagnostics` 與模式 A `findings`/`suggestions`/`impression` 設為必填且移除多餘欄位，避免 thinking token 擠壓或省略欄位。
- `callGeminiWithCatch` 加上 `thinkingBudget` 上限、`maxOutputTokens: 16384`、最多 2 次自動重試（含空 `findings` 與 JSON 解析失敗重試），並於 `sanitizeJsonControlCharacters` 修復字串內未跳脫的英文雙引號。
- 強化繁體中文（`zh-TW`）規範與友善翻譯 Gemini `402` / `429` / `503` / `invalid JSON` 錯誤訊息，前端錯誤 Toast 加入 160 字截斷避免版面溢出。
- `UPLOAD COMPLETE` 徽章移至左上角（`top-4 left-4`）不遮擋播放鍵；移除 `EMA 平滑係數 γ` 與圖表標題 `Vt / V̄t / m/s` 的 `uppercase` 樣式；調整 Recharts Y 軸寬度與上下邊距避免刻度貼邊。

## 2026-12-22 Splash-Augmented YOLOv11 ONNX & Quantitative Kinematic Pipeline

將模式 A 升級為完全遵循 [PMC13625447](https://pmc.ncbi.nlm.nih.gov/articles/PMC13625447/) 的三階段量化分析架構（**YOLOv11 目標偵測與追蹤 → 純數學運動學量化 → 純數據驅動 LLM 報告轉譯**），不再將原始影片交由 Gemini「看畫面猜測」。

### Stage 1：瀏覽器端 Splash-Augmented YOLOv11n-Swim ONNX 偵測與追蹤
- 新增 `public/models/yolo11n-swim.onnx`（10.13 MB，`opset 17`，輸入 `[1, 3, 640, 640]`、輸出 `[1, 5, 8400]`）：
  - 以論文官方開源資料集 `T-bjq/sw-data`（145 張泳池影像，切分 train 123 / val 22）搭配多尺度選手裁切（2.5x、4.5x）、近景泳池訓練幀與論文 Eq. 1 Perlin-noise 水花注入增強（共 512 張訓練圖）進行 18 epochs `freeze=10` 微調訓練。
  - 驗證集指標（22 張 / 170 實例）：Precision **0.8097**、Recall **0.7412**、mAP@0.5 **0.8448**、mAP@0.5:0.95 **0.3332**。
  - 未見過之 Japan Open 50m 自由式影片盲測（48 幀 @ 4 FPS，`2s–14s`）：`conf ≥ 0.20` 偵測率 **89.6% (43/48)**、`conf ≥ 0.35` 偵測率 **85.4% (41/48)**、平均最高信心度 **50.1%**。
- 自託管單執行緒 SIMD WebAssembly ONNX Runtime（`onnxruntime-web@^1.21.0`）：將 `ort-wasm-simd-threaded.wasm`（12.08 MB）與 `ort-wasm-simd-threaded.mjs`（26 KB）置於 `public/ort/`，免除外部 CDN 與 COOP/COEP 限制（避免影響 Firebase Google 登入彈窗），並更新 `vercel.json` 路由排除 `/models/` 與 `/ort/`。
- 新增 `src/services/yolo11Detector.ts`：支援 `640×640` letterbox 前處理、畫面上緣池岸／看台 1D 水平鏡頭平移補償（camera-pan estimation）、`[1, 5, 8400]` 張量解碼與 NMS，以及受 ByteTrack 啟發之信心強化雙階段多選手追蹤與互動式目標選手切換。

### Stage 2：純數學運動學量化計算與視覺化疊加
- 更新 `utils/kinematics.ts` 與 `src/types.ts`：新增 `computeYoloKinematicProfile`，純數學計算 YOLOv11 追蹤率（%）、遺失秒數、平均信心度（%）、鏡頭平移補償後之公尺級位移、Eq. 6 Homography、Eq. 7 瞬時速度 $V_t$、Eq. 8 EMA 平滑速度 $\bar{V}_t$、速度衰減 $\Delta V$、4 段配速量化分段表（`segments`）、邊界框長寬比震盪划頻（`estimatedStrokeRateSpm`）與預估划距（`estimatedDpsM`）、自動階段標記與壓縮軌跡 `trackedBoxes`。
- 更新 `src/components/KinematicProfilerPanel.tsx`、`src/components/KinematicReportSection.tsx` 與 `src/App.tsx`：
  - 選擇影片後自動執行瀏覽器端 YOLOv11 掃描並顯示進度條；掃描期間鎖定「開始 AI 分析」按鈕。
  - 於模式 A 預覽與報告 `<video>` 播放器即時疊加 SVG 追蹤框與移動軌跡（可點擊切換目標選手、可開關追蹤框疊加）。
  - 顯示 6 張 YOLOv11 量化指標卡（`YOLOv11 追蹤率`、`平均偵測信心`、`Peak V̄`、`Mean V̄`、`速度衰減 ΔV`、`量化划頻 / eDPS`）與 4 段量化分段表。

### Stage 3：純數據驅動之語意報告轉譯（不傳送原始影片）
- 更新 `api/analyze.ts` 與 `server/gemini.ts`：當模式 A 帶有 `inputs.kinematicProfile?.detectorModel && inputs.kinematicProfile?.serializedTokens` 時，跳過 `uploadVideoToGeminiFile`（不上傳原始影片至 Gemini），改以 `PMC_YOLOV11_QUANTITATIVE_MODE_A_PROMPT` 嚴格將 YOLOv11 量化數據轉譯為繁體中文運動科學報告，禁止捏造未量測的 3D 關節角度或輸出內部變數名稱。

### 驗證結果
- `npm.cmd run lint`（`tsc --noEmit`）：通過。
- API `tsc --noEmit`（`api/analyze.ts`、`api/cors.ts`、`api/files/start-upload.ts`、`api/reports/[id]/status.ts`、`utils/kinematics.ts`）：通過。
- `npx.cmd tsx test-kinematics.ts`：6/6 通過（含 YOLOv11 量化遙測測試 `SPM=51.3, eDPS=2.44m, trackingRate=96%`）。
- `npm.cmd run build`（`vite build`）：通過，確認 `dist/models/yolo11n-swim.onnx`、`dist/ort/ort-wasm-simd-threaded.{wasm,mjs}` 完整打包。

### 同日校正更新（跟拍鏡頭速度正規化、軌跡縫合與單一播放器疊加）
- **追蹤片段縫合與跳台分離**（`src/services/yolo11Detector.ts`）：排除起跳台上直立選手（改記 `firstBlockTimeSec` 供入水滑行距離推算）、改用中段背景帶（避開靜態計分板）搭配水平梯度門檻估算 1D 鏡頭平移、阻尼化預測外推並新增 `stitchTrackFragments` 縫合短缺口（`<= 1.2s` 線性插值供 SVG 平滑顯示；追蹤率改以實際入水視窗計算）。
- **廣播跟拍鏡頭運動學校正**（`utils/kinematics.ts`）：加入 3 點質心平滑抑制單幀伸手抖動、區間鏡頭平移積分、起跳入水／水下滑行距離補償（`startDistOffsetM`），並以有號前進趨勢搭配兩輪物理速度上下限夾制，消除跟拍影片出現 `4–5.5 m/s` 異常峰值之問題；同步於 `api/analyze.ts` 與 `server/gemini.ts` 補充入水距離說明。
- **單一整合播放器與暫停跳轉同步**（`src/components/KinematicProfilerPanel.tsx`、`src/components/KinematicReportSection.tsx`、`src/App.tsx`）：移除模式 A 輸入頁重複的純預覽 `<video>`，整合上傳進度徽章與「更換影片」按鈕至 YOLOv11 追蹤框播放器；輸入與報告 `<video>` 皆補上 `onSeeked` / `onLoadedData` 即時同步 SVG 追蹤框；報告橫幅明確標示「純量化數據驅動 Stage-3 診斷（未傳送原始影片供 AI 猜測）」。
- **驗證結果**：`npm.cmd run lint`、API `tsc --noEmit`、`npx.cmd tsx test-kinematics.ts`（**7/7 通過**，Japan Open 跟拍模擬 `startDist=5.96m, mean=1.93m/s, peak=2.18m/s`）與 `npm.cmd run build` 皆通過。
- **主目標覆蓋率排序優化**（`src/services/yolo11Detector.ts`）：提升最小偵測幀數門檻並加入全片覆蓋率（`globalCoverage`）與時間跨度（`spanCoverage`）權重，確保主目標自動鎖定完整趟次泳者而非末段短暫片段。
- **長影片（60s+）有效取樣率校正與 `100m` 預設距**（`src/services/yolo11Detector.ts`、`src/components/KinematicProfilerPanel.tsx`）：改用實際有效取樣率 `effectiveFps = (frameTimes.length - 1) / spanSec` 計算插值門檻與動態最大斷軌容許間隔，避免長距離 100m 影片於相鄰取樣幀間誤觸發線性插值；並於介面補上 `100m` 距離快捷鈕。

## 2026-12-24 瀏覽器端 WebCodecs 720p 自動壓縮轉檔（解決 >200MB 與 4K MOV 上傳限制）

- **選檔門檻放寬至 1.5GB**（`src/App.tsx`、`src/services/videoCompressor.ts`）：移除原有 200MB 前端選檔硬限制（原為舊版後端上傳 Gemini 之瓶頸；現行架構已改於瀏覽器本地跑 YOLOv11 並僅傳送量化數據給 `/api/analyze`）。
- **瀏覽器內自動 720p MP4 壓縮管線**（`src/services/videoCompressor.ts`）：
  - 凡影片大於 `50MB` 或副檔名／MIME 為 `.MOV`（`video/quicktime`），優先採用 **`mediabunny`（WebCodecs API 硬體加速解碼／H.264 編碼）**，於瀏覽器內轉為 `720p 30fps H.264 MP4`（約 3.5 Mbps）；若原始音軌為 iPhone `apple_apac` 等瀏覽器無法轉碼格式則自動略過音軌確保視訊成功輸出。
  - 若瀏覽器不支援 WebCodecs，自動降級為 `<canvas> + MediaRecorder` 720p 轉檔備援；若兩者皆無法解碼但原檔 `<= 1GB`，亦允許改用原檔直接分析與上傳（對齊 `api/files/start-upload.ts` 1GB Signed URL 上限）。
  - 免設定 `COOP / COEP` 標頭，不影響 Firebase Google 彈窗登入流程。
- **介面整合**（`src/App.tsx`、`src/components/KinematicProfilerPanel.tsx`）：新增即時壓縮進度卡片與取消鈕，壓縮完成後顯示節省比例膠囊徽章，並立即對產出的 720p MP4 執行 YOLOv11 本地掃描與背景 Firebase Storage 上傳。
- **驗證結果**：`npm.cmd run lint`、API `tsc --noEmit`、`npx.cmd tsx test-kinematics.ts`（8/8 通過）與 `npm.cmd run build` 皆通過。
