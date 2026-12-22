# 減重教練

## 簽章與換新版（重要）
- 這個專案的 `package` 名稱已改為 `com.dietcoach.app`，會和舊版 App **同時存在**，不會互相衝突。
- 搬家流程：安裝新 App → 在舊 App「設定 → 備份與還原」匯出備份 → 在新 App 匯入還原 → 確認沒問題後再解除安裝舊 App。
- 之後所有更新都用同一把簽章（repo 裡的 `debug.keystore`），可以直接覆蓋安裝。
- 打包後在 Actions 的「Verify signing key」步驟會比對簽章；不一致時打包會失敗（紅色叉叉），不會產出裝不上的 APK。


## 最簡單：用 GitHub 雲端打包 APK（不用裝任何開發工具）
1. 註冊／登入 github.com，建立一個新的 repository。App 的「線上更新」會從這個 repository 的 main 分支下載新版，所以要用 **Public**；若改成 Private，線上更新會失效，只能重裝 APK。
2. 把這個資料夾的所有檔案（包含隱藏的 `.github` 資料夾）上傳到 repository 的 main 分支。
3. 到 repository 的 **Actions** 分頁 → 選 **Build APK** → **Run workflow**。
4. 約 5～10 分鐘後，點進完成的那次執行，在頁面底部 **Artifacts** 下載 `diet-coach-apk`，解壓縮得到 `app-debug.apk`。
5. 把 APK 傳到手機，開啟安裝（需允許「安裝未知來源應用程式」）。
6. 打開 App：第一次會出現 3 步驟的設定引導（AI 金鑰 → 基本資料 → 連接 Health Connect）。之後設定頁的每一欄改了都會自動儲存，提醒時間改了也會自動套用。

以下是進階手動建置方式：

## 建置步驟
1. 安裝 Node.js 22+（Capacitor 8 的最低需求）與 Android Studio。
2. `npm ci`（依 package-lock.json 安裝固定版本）
3. `npx cap add android`
4. `bash scripts/patch-android.sh`（加權限、固定簽章、版本號、背景執行外掛設定，和雲端打包一樣）
5. `npx cap sync android && npx cap open android`，接上手機按 Run。
6. 手機端：Android 14+ 內建 Health Connect；較舊版本請到 Play 商店安裝。並確認你的手錶/運動 App（Fitbit、Samsung Health 等）已開啟寫入 Health Connect。

## 使用
預設開啟「營養師課程」：用份數、不算熱量，每餐份數在「設定 → 營養師的每餐份數」修改。
設定頁填入目標與 Gemini API Key（到 aistudio.google.com 免費申請，預設使用免費方案可用的 gemini-3.8-flash） → 同步 Health Connect → 拍照記錄每餐（包裝食品可以直接拍營養標示）→ 按「今日總結／本週檢討／本月檢討」。
週、月檢討會帶入上一次的建議，檢查是否落實並調整方向。

## 資料來源
- 食物庫的「常見食物」數值來自衛生福利部食品藥物管理署「食品營養成分資料庫」（政府資料開放授權條款第1版）。

## 注意
- 推到 main 後，已安裝的 App 開啟時會自動下載新版畫面與程式（設定頁最下面「檢查更新」）；改到 Android 權限、外掛、`index.html` 最後的開機程式，或背景自動總結（`runners/background.js`）時，要重裝 APK 才會完全生效。
- API Key 存在手機本機，僅適合個人自用；若要給別人使用，請改成透過自己的後端轉發。
- 資料都在手機本機（IndexedDB），照片會縮圖；若要換手機，請用「設定 → 備份與還原」。
- 套件版本已鎖定在 package.json / package-lock.json。要升級時請一次升一個、在本機確認能打包，再推上 GitHub。
