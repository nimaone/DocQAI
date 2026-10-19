# طرح پیاده‌سازی: تغییر مدل llama.cpp از UI + پشتیبانی سرور خارجی

## درک نیاز
کاربر می‌خواهد مثل اپ **Jan**:
1. **لیست مدل‌های موجود** را ببیند (model library موجود در `Settings → AI Models`)
2. **مدل llama.cpp** را از UI انتخاب/تغییر دهد
3. **سرور llama.cpp خارجی** (نه bundled) را پیکربندی کند و مدل‌های آن را مدیریت کند
4. همه این‌ها بدون ری‌استارت دستی سرور Node کار کنند

---

## معماری موجود (خلاصه)
| بخش | وضعیت |
|------|-------|
| **Model Library (SQLite)** | ✅ پیاده شده: `modelCatalog.js` + `models` table — discovery، add/remove، metadata استخراج |
| **Settings API** | ✅ کامل: `GET/PUT/PATCH /api/settings`، `/api/settings/models`، `/api/settings/llamacpp/*` |
| **Settings UI** | ✅ کامل: `SettingsPage` → tab `models` → `ModelLibrary`، `AddModelDialog`، `LlamaCppPanel` |
| **Chat Model Picker** | ✅ کامل: `ChatPage` dropdown با `applyModel('llamacpp:<name>')` |
| **In-process GGUF switching** | ✅ `localModelService.chat(options.modelPath)` |
| **Bundled llama-server.exe** | ⚠️ **فقط شروعِ یک‌باره** — `llamaServerManager` مدل را از `.env` در boot می‌خواند و قابل سوییچ در runtime نیست |
| **External llama.cpp** | ✅ از قبل پشتیبانی شده: `settings.llamaCppUrl` + `settings.llamaCppModel`، در هر request خوانده می‌شود |

---

## خلأ‌ها که باید پر شوند

### 1. سوییچ مدلِ bundled llama-server.exe در Runtime
افزودن endpoint جدید در `settingsRoutes.js`:
```
POST /api/settings/llamacpp/switch-bundled-model
Body: { modelPath: "/absolute/path/to/model.gguf" }
```
عملکرد:
- `llamaServerManager.stop()`
- `cfg.model = modelPath` (به‌روزرسانی حافظه)
- `llamaServerManager.start()` (منتظر `/health == 200`)
- برگرداندن `{ success, model: basename(modelPath), url }`

⚠️ در `.env` هم بایستی `LLAMA_SERVER_MODEL` آپدیت شود تا بعد از ری‌استارت سرویس Node هم حفظ بماند.

### 2. UI برای انتخاب مدل bundled
در `LlamaCppPanel.tsx` یا یک تب/پنل جدید:
- اگر `llamaCppUrl` برابر `http://127.0.0.1:8080` (پیش‌فرض) است → نمایش لیست مدل‌های `modelLibrary` که در диск موجود‌اند
- دکمه "Use on bundled server" که `POST /api/settings/llamacpp/switch-bundled-model` می‌زند
- نشان‌دهنده وضعیت: «در حال لود...»، «آماده»، «خطا»

### 3. تمایز بین Bundled vs External در UI
- `LlamaCppPanel` فعلی متمرکز روی **سرور خارجی** است (test connection → list models → Use)
- نیاز به یک indicator کوچک: «Bundled server (پیش‌فرض پورت 8080)» یا «External server»
- برای External: رفتار فعلی عالی است — فقط URL تست می‌شود، مدل‌ها لیست می‌شوند، انتخاب ذخیره می‌شود

### 4. Persistence در `.env` برای bundled
هر بار مدل bundled عوض شد، `server/.env` آپدیت شود (`LLAMA_SERVER_MODEL=...`). این کار در endpoint سمت سرور انجام می‌شود.

---

## فایل‌هایی که باید تغییر کنند

| فایل | تغییر |
|------|-------|
| `server/services/llamaServerManager.js` | ✅ export `switchModel(modelPath)` و `updateEnvModel(modelPath)` (هم‌اکنون فقط start/stop/status دارد) |
| `server/routes/settingsRoutes.js` | افزودن `POST /api/settings/llamacpp/switch-bundled-model` (auth required) |
| `server/sqlite_repos/models.js` | هم‌اکنون `listModels()` وجود دارد — برای UI bundled کافی است |
| `client/src/api/settings.ts` | اضافه کردن `switchBundledLlamaCppModel(modelPath)` |
| `client/src/components/settings/LlamaCppPanel.tsx` | ساده‌سازی: دو حالت (Bundled/External) با UI مناسب هرکدام |
| `client/src/i18n/locales/en.json` + `fa.json` | کلیدهای جدید برای پیام‌های bundled switching |
| `server/.env` | در runtime آپدیت می‌شود (نه در کد) |

---

## UI Flow پیشنهادی (Jan-like)

```
Settings → AI Models tab
├── Model Library (همان حالا)
├── LLM Provider: [local | llamacpp | auto | ...]
└── llama.cpp Server Configuration
    ├── Mode: (○) Bundled (port 8080)  (○) External URL: [____________] [Test]
    │
    ├── If Bundled:
    │   ├── Current model: Tiny-Aya-3.3B... [● Ready]
    │   ├── Available models (from library):
    │   │   ☐ model1.gguf  [Use on bundled]
    │   │   ☐ model2.gguf  [Use on bundled]
    │   │   ...
    │   └── [Add model to library] → discover → add
    │
    └── If External:
        ├── Connected to: http://192.168.1.50:8080 [● Connected]
        ├── Models served by that server:
        │   ☐ qwen3-8b  [Use]
        │   ☐ deepseek-r1...
        │   ...
        └── [Refresh models]
```

---

## نکات فنی مهم
1. **تنها bundled server نیاز به restart دارد** — External server فقط `settings.llamaCppModel` آپدیت می‌شود
2. **Model Library یکجا برای هر دو کار می‌کند** — `modelCatalog.listModels()` هم برای local in-process هم برای bundled استفاده می‌شود
3. **ChatPage dropdown** از قبل `llamacpp:<name>` پشتیبانی می‌کند — وقتی bundled model عوض می‌شود، اگر کاربر `llamacpp:current` انتخاب کرده باشد، درخواست جدید به مدل جدید می‌رود
4. **Health polling**: `LlamaCppPanel` می‌تواند هر ۱۰ ثانیه `/health` بزند و badge را به‌روز کند

---

## مراحل اجرا
1. **Backend**: `llamaServerManager.switchModel()` + endpoint `switch-bundled-model` + آپدیت `.env`
2. **API Client**: `switchBundledLlamaCppModel()` در `settings.ts`
3. **UI**: `LlamaCppPanel` بازنویسی برای دو حالت Bundled/External
4. **i18n**: اضافه کردن رشته‌های FA/EN
5. **تست End-to-End**: تغییر مدل bundled → صحت `/health` → چت با مدل جدید

---

## سوالات برای تصمیم‌گیری