# 追劇紀錄

記錄看過的電視劇和電影：什麼時候看、在哪裡看、評分 1–5 星。手機、電腦用同一個網址打開，透過你自己的 Google Apps Script 和 Google 試算表同步。

## 檔案

| 檔案 | 用途 |
|---|---|
| `index.html`、`style.css`、`app.js` | 網頁本身（純 HTML/JS，不用建置，可直接放 GitHub Pages） |
| `store.js` | 資料層：瀏覽器本機快取＋同步，資料結構寫在開頭註解 |
| `gas/Code.gs` | 貼到 Google Apps Script 的同步後台 |
| `rec.js` | 推薦功能（右上角「推薦」按鈕） |
| `gas/Recommend.gs` | 推薦功能後台 |
| `gas/Tmdb.gs` | 用 TMDB 搜尋片名、帶入類型和海報（推薦功能也用它） |

## 設定同步（只要做一次，約 5 分鐘）

1. 開一個新的 Google 試算表，例如命名「追劇紀錄」。
2. 選單「擴充功能 → Apps Script」，把 `gas/Code.gs` 的內容整個貼上取代；再按「＋ → 指令碼」新增 `Tmdb.gs`、`Recommend.gs`，分別貼上 `gas/Tmdb.gs`、`gas/Recommend.gs`。存檔。
3. 左側齒輪「專案設定」→ 最下面「指令碼屬性」新增：
   - `APP_TOKEN`：一串自己想的長密碼
   - `TMDB_API_KEY`：TMDB 的 API Key（到 themoviedb.org 註冊後在「設定 → API」申請，免費）。有了它，新增紀錄時只要打片名，就會跳出搜尋結果，選一個自動帶入類型和海報。沒設定也能用，只是類型要自己填。
4. 右上「部署 → 新增部署作業」→ 類型選「網頁應用程式」：
   - 執行身分：**我**
   - 誰可以存取：**所有人**（靠上面那串密碼擋人）
   按部署，第一次會要你授權，允許後複製「網頁應用程式網址」（結尾是 `/exec`）。
5. 打開網頁 → 右上「⋯」→「同步設定」，貼上網址和密碼，按「儲存並同步」。手機和電腦各做一次這一步。

之後每次新增、編輯、刪除都會自動同步；打開網頁或手機切回來時也會抓一次最新資料。

> 改了 `Code.gs` 之後要「部署 → 管理部署作業 → 編輯 → 版本選新版本」，網址才會用到新程式碼。設定好下面的自動部署就不用手動做了。

## GAS 自動部署（一次性設定）

設定完之後，每次 `gas/` 有改動推到 `main`，GitHub Actions 會自動把程式碼推到 Apps Script，並更新**原本那個**部署，`/exec` 網址不會變。也可以在 repo 的 Actions →「部署 GAS」→ Run workflow 手動跑。

1. 打開 https://script.google.com/home/usersettings ，把「Google Apps Script API」切成**開啟**。
2. 在電腦的 PowerShell 執行（需要已裝 Node.js），會開瀏覽器請你用同一個 Google 帳號授權：
   ```powershell
   npx @google/clasp@2.4.2 login
   ```
   成功後會在 `C:\Users\你的名字\.clasprc.json` 產生授權檔。版本請用 2.4.2，跟自動部署用的一致。
3. 找兩個 ID：
   - **SCRIPT_ID**：Apps Script 編輯器左側齒輪「專案設定」→「指令碼 ID」。
   - **DEPLOYMENT_ID**：「部署 → 管理部署作業」→ 點目前的網頁應用程式 →「部署作業 ID」（`AKfy` 開頭那串）。
4. 到 repo 的 Settings → Secrets and variables → Actions → New repository secret，新增三個：
   - `SCRIPT_ID`、`DEPLOYMENT_ID`：貼上第 3 步的值。
   - `CLASPRC_JSON`：在 PowerShell 執行 `Get-Content $HOME\.clasprc.json -Raw | Set-Clipboard`，直接貼上剪貼簿內容。
   （有裝 GitHub CLI 的話也可以：`Get-Content $HOME\.clasprc.json -Raw | gh secret set CLASPRC_JSON -R danveloper99/tv-log`）
5. 到 Actions →「部署 GAS」→ Run workflow 跑一次，綠勾就完成了。

注意：
- 自動部署會讓線上專案跟 `gas/` 資料夾**完全一樣**：只在線上編輯器新增、沒放進 repo 的檔案會被刪掉。以後改 GAS 請改 repo 裡的檔案。
- `.clasprc.json` 等於你 Google 帳號操作 Apps Script 的鑰匙，不要貼到聊天、issue 或 commit 裡。要撤銷時到 https://myaccount.google.com/permissions 移除「clasp」的存取權。
- 指令碼屬性（`APP_TOKEN`、`TMDB_API_KEY`）不受影響，不會被覆蓋。

## 資料存在哪

- 每台裝置的瀏覽器有一份（沒網路也能用，之後再同步）。
- Google 試算表的「entries」工作表有一份完整的。
- 「⋯」選單裡可以匯出 JSON 備份；匯入會合併，同一筆以較新的修改為準。
