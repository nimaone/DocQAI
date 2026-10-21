# ایده‌های قابل‌استفاده از پروژه LocalGPT (`J:\lacalGPT2`)

> **منبع:** هیستوری چت Cline — سشن `1792519151390_elo90`
> `C:\Users\nima\.cline\data\sessions\1792519151390_elo90\1792519151390_elo90.messages.json` → `messages[282]`
> تاریخ سشن: 2026-10-20 · مدل: `reflection/beam-free` · cwd: `j:\project\DocQAI`
>
> پروژه مبدأ: یک پلتفرم RAG محلی (Python + Next.js). ۱۰ ایده از کد آن استخراج و با کد فعلی DocQAI مقایسه شد.

---

## فهرست ۱۰ ایده

| # | ایده | منبع در localGPT2 | وضعیت DocQAI | ارزش |
|---|---|---|---|---|
| ۱ | **Semantic Cache با TTL** — کش بر پایهٔ شباهت کسینوسی embedding پرسش (نه تطابق متن)، دو سطح scope: `session` و `global`، کنترل با `semantic_cache_threshold` | `rag_system/agent/loop.py:125` (`_find_in_semantic_cache`) | ✅ **پیاده شد** — `server/services/semanticCache.js`؛ scope = کاربر + سشن + مجموعه اسناد (نه نشت بین اسناد)، TTL و آستانهٔ شباهت از تنظیمات | 🔥 بالا |
| ۲ | **Answer Verification / Groundedness** — یک LLM call جداگانه با پرامپت few-shot، خروجی JSON `{verdict, is_grounded, reasoning, confidence_score}`؛ در صورت تأییدنشدن grounding هشدار به کاربر | `rag_system/agent/verifier.py` | ✅ **پیاده شد** — `server/services/answerVerifier.js`؛ همان پرامپت few-shot، خروجی JSON، confidence به‌درصد و نشان در UI. یک LLM call اضافه است، پس پیش‌فرض خاموش است | 🔥 بالا |
| ۳ | **Contextual Enrichment** — قبل از embed، خلاصهٔ ۲–۵ جمله‌ای از متن اطراف چانک prepend می‌شود: `Context: <summary>\n\n---\n\n<original>`؛ متن اصلی دست‌نخورده در `metadata.original_text` | `rag_system/indexing/contextualizer.py` | ❌ ندارد — `documentService.js:438` مستقیم `normalizeText → splitSentences → chunk` | 🔥 بالا |
| ۴ | **Query Decomposition** — پرسش پیچیده به چند زیرپرسش شکسته، هرکدام جداگانه بازیابی و با `compose_sub_answers` ترکیب می‌شود | `rag_system/retrieval/query_transformer.py` (`QueryDecomposer`) | ✅ **پیاده شد** — `server/services/queryDecomposer.js`؛ همان ساختار JSON (`requires_decomposition` / `resolved_query` / `sub_queries`)، حداکثر ۱۰ زیرپرسش، و fusion با RRF روی رتبه‌بندی‌ها | 🔥 بالا |
| ۵ | **Context Expansion / Neighboring Chunks** — بعد از رتبه‌بندی، چانک‌های مجاور هر نتیجهٔ برتر (`window_size`) به context اضافه می‌شوند | `rag_system/pipelines/retrieval_pipeline.py:170` (`_get_surrounding_chunks_lancedb`) | ❌ ندارد — فقط خود چانک برگردانده می‌شود | متوسط+ |
| ۶ | **Smart Routing + Overview** — مرحلهٔ ۱ ارزان: routing بر اساس overview هر سند (خلاصهٔ ۱۲۰ توکنی از ۵ چانک اول) → JSON `{category: "rag_query" \| "direct_answer"}`؛ مرحلهٔ ۲ گران: LLM triage | `rag_system/agent/loop.py` (`_triage_query_async`, `_route_via_overviews`) + `rag_system/indexing/overview_builder.py` | ❌ ندارد — همیشه RAG است | متوسط |
| ۷ | **Sentence Pruning (هرس جملات)** — حذف جملات بی‌ربط هر چانک با `naver/provence-reranker-debertav3-v1` تا context فشرده شود | `rag_system/rerankers/sentence_pruner.py` | ❌ ندارد — **ریسک فارسی**: مدل‌های BERT با فارسی آموزش ندیده‌اند و ممکن است اطلاعات را حذف کنند ⇒ باید opt-in و قابل خاموش‌کردن در UI باشد | متوسط |
| ۸ | **Hybrid Search: BM25 + Dense + RRF** | `rag_system/retrieval/retrievers.py` | ✅ **پیاده شد** — RRF fusion از قبل موجود بود (`chatService.js:9,167,170,416-437`) و حالا `keywordSearch` یک **BM25 واقعی** است با `k1=1.2`, `b=0.75` و IDF (به‌جای TF-overlap) | متوسط |
| ۹ | **Late Chunking** — کل سند یک‌جا به مدل embedding داده می‌شود، per-token hidden states جمع‌آوری و داخل span هر چانک mean-pool می‌شود | `rag_system/indexing/latechunk.py` | ❌ ندارد — ولی DocQAI از `bge-m3` استفاده می‌کند که خودش ۸۱۹۲ token context دارد ⇒ مزیت late chunking تقریباً رایگان ⇒ **اولویت پایین** | کم |
| ۱۰ | **Graph Extraction (گراف دانش)** — استخراج entity/relation با LLM، ساخت گراف، `GraphQueryTranslator` برای query به گراف | `rag_system/indexing/graph_extractor.py` + `rag_system/retrieval/retrievers.py` (`GraphRetriever`) | ❌ ندارد — هزینهٔ استخراج بالا (۲ LLM call × هر چانک) و خودِ `GraphExtractor` مدیریت خطای ضعیفی دارد ⇒ **فعلاً رد شود** | کم |

---

## اولویت‌بندی پیشنهادی

| # | ایده | ارزش | سختی | محل پیاده‌سازی در DocQAI |
|---|---|---|---|---|
| ۱ | Semantic Cache | 🔥 بالا | کم | `chatService.js` — قبل از `retrieveChunks` |
| ۲ | Answer Verification | 🔥 بالا | کم | `chatService.js` — بعد از تولید پاسخ |
| ۳ | Contextual Enrichment | 🔥 بالا | متوسط | `documentService.js` — قبل از `embedTexts` |
| ۴ | Query Decomposition | 🔥 بالا | متوسط | `chatService.js` — قبل از retrieval |
| ۵ | Context Expansion | متوسط+ | کم | `chatService.js` — بعد از رتبه‌بندی |
| ۶ | Smart Routing + Overview | متوسط | متوسط | ستون جدید `overview` برای سند + `chatService.js` |
| ۷ | BM25 واقعی | متوسط | کم | جایگزینی `keywordSearch` (`chatService.js:397`) با پیاده‌سازی سبک JS (نه `rank_bm25` پایتون) |
| ۸ | Sentence Pruning | متوسط (ریسک فارسی) | متوسط | opt-in در تنظیمات |
| ۹ | Late Chunking | کم (bge-m3 دارد) | زیاد | — |
| ۱۰ | Knowledge Graph | کم | زیاد | — |

---

## نکات مهم برای DocQAI که در LocalGPT نیست و باید حفظ شود

- **احراز هویت و multi-user:** LocalGPT تک‌کاربره است. session-scoped cache در DocQAI باید به `sessionId` مقید شود.
  <br>⚠️ این بخش در پیام اصلی Cline **نیمه‌کاره قطع شده** بود (متن تا «… باید به `sessionId`»).
- **نشت کش:** scope کش باید `session` باشد، وگرنه پاسخِ سندِ سند A به سندِ سند B نشت می‌کند.
- **نگهداری احراز هویت:** در LocalGPT هیچ لایهٔ auth/multi-user وجود ندارد؛ این قابلیت‌ها نباید در مهاجرت از دست بروند.

---

## وضعیت پیاده‌سازی در DocQAI (بر اساس بررسی کد و تاریخچهٔ git)

هیچ‌کدام از ۱۰ ایده به‌طور کامل پیاده‌سازی نشده‌اند. تنها ایدهٔ مرتبط، **#8 (Hybrid Search)** است که پیش از آن تحلیل هم موجود بود:

| ایده | وضعیت در کد فعلی | شواهد |
|---|---|---|
| #1 Semantic Cache | ✅ **پیاده شد** | سرویس `server/services/semanticCache.js` (کش در حافظهٔ پروسه، LRU + TTL)، یکپارچه در `chatService.generateResponse` (بردار سؤال یک‌بار embed می‌شود و هم برای کش و هم برای بازیابی استفاده می‌شود)، scope = `user::session::documents` تا پاسخِ سند A به سند B نشت نکند، پاسخ degraded کش نمی‌شود، با حذف سشن کش پاک می‌شود. تنظیمات: `semanticCacheEnabled` / `semanticCacheThreshold` (۰٫۹۵) / `semanticCacheTtlMinutes` (۳۰). تست: `__tests__/semanticCache.test.js` (۹) + `__tests__/semanticCacheIntegration.test.js` (۴) |
| #2 Answer Verification | ✅ **پیاده شد** | `server/services/answerVerifier.js`: پرامپت few-shot همان verifier محلی (سه مثال + قالب JSON)، context به ۴۰۰۰ کاراکتر محدود، پارسینگ مقاوم (کدفنس JSON، متن اضافه، شیء متوازن) و **confidence صفر = خطای پارس = اصلاً گزارش نمی‌شود** (همان نکتهٔ تحلیل). در `chatService.verifyGroundedness` صدا زده می‌شود: فقط وقتی اسناد و پاسخ معتبر هستند، و پاسخ degraded بررسی نمی‌شود. نتیجه در ستون `verification` پیام ذخیره می‌شود (پس بعد از رفرش باقی می‌ماند) و نشان «مبتنی بر اسناد ۸۵٪ / پشتوانهٔ کافی ندارد» در UI نشان می‌دهد. تنظیمات: `answerVerification` (پیش‌فرض خاموش — یک LLM call اضافه روی CPU) و `answerVerificationMinConfidence` (۷۰). تست: `__tests__/answerVerifier.test.js` (۱۰) + `__tests__/answerVerificationIntegration.test.js` (۵) |
| #3 Contextual Enrichment | ❌ پیاده نشده | `documentService.js:518-519` مستقیم normalize/split می‌کند؛ هیچ LLM call قبل از embed نیست |
| #4 Query Decomposition | ✅ **پیاده شد** | `server/services/queryDecomposer.js`: همان پرامپت و همان قالب JSONِ `QueryDecomposer` محلی (تشخیص نیاز به تجزیه + **حل ارجاع‌ها**: «و هزینه‌اش؟» با تاریخچهٔ گفتگو به پرسش خودبسنده تبدیل می‌شود)، حداکثر ۱۰ زیرپرسش با حذف تکراری‌ها، و در صورت خطا/JSON نامعتبر fallback به خود پرسش. در `chatService.findRelevantSources` هر زیرپرسش جداگانه embed + بازیابی (dense + BM25 + RRF) می‌شود و رتبه‌بندی‌ها با RRF روی هم merge می‌شوند (`mergeQueryRankings`؛ امتیاز نمایشی = بهترین شباهت معنایی بین همهٔ زیرپرسش‌ها). همهٔ زیرپرسش‌ها در **یک** فراخوانی embed می‌روند و بردار خود پرسش دوباره استفاده نمی‌شود. تنظیم: `queryDecomposition` (پیش‌فرض خاموش — یک LLM call اضافه). تست: `__tests__/queryDecomposer.test.js` (۹) + `__tests__/queryDecompositionIntegration.test.js` (۳) |
| #5 Context Expansion | ❌ پیاده نشده | در `chatService.js` هیچ ارجاعی به `chunkIndex±1` یا `windowSize` برای بازیابی نیست |
| #6 Smart Routing | ❌ پیاده نشده | هیچ `triage`/`overview` در کد؛ `generateResponse` مستقیم به RAG می‌رود |
| #7 Sentence Pruning | ❌ پیاده نشده | هیچ ارجاعی به Provence/Prune |
| #8 Hybrid Search | ✅ **پیاده شد** | RRF fusion موجود (`chatService.js:167-175`, `rrfFuse` در `:416-437`)؛ `keywordSearch` اکنون BM25 واقعی است: `k1=1.2`, `b=0.75`, IDF به سبک Lucene، طول نرمال‌سازی‌شده، و relevance نرمال‌شده به بازهٔ 0..1. توکنایزر هم حروف عربی (`ي/ك/ة/ى`) و ارقام عربی-هندی را به فارسی/لاتین fold می‌کند. تست: `server/__tests__/bm25.test.js` (۷ تست) |
| #9 Late Chunking | ❌ پیاده نشده | — |
| #10 Knowledge Graph | ❌ پیاده نشده | — |

### کارهایی که در همان بازهٔ زمانی انجام شد (به‌جای ایده‌های بالا)
- ماژول ترمیم نیم‌فاصلهٔ فارسی (`faZwnj.js` + داده‌های `faZwnj*.json`): کمیت‌ها `7b05dc9`, `853fc8d`, `228dbde` (۲۰۲۶-۱۰-۲۱)
- اصلاح چانک‌بندی/RTL اسناد فارسی (PDF با متن معکوس) در `server/services/documentService.js` + `verify-fa.js` + تست `__tests__/documentProcessing.test.js`
- `4776a98` — بهینه‌سازی سرعت پردازش اسناد
- بازنویسی UI چت با streaming/thinking، سوییچ مدل، حالت‌های RAG-off/Think/Stream (`c455192`, `79d5bd5`, `61b2655`, `e9184c1`)

> **نتیجه:** از ۱۰ ایده، **#8 (BM25)**، **#1 (Semantic Cache)**، **#2 (Answer Verification)** و **#4 (Query Decomposition)** پیاده شدند. بقیه هنوز وارد کد نشده‌اند؛ کارِ آن سشن روی ترمیم نیم‌فاصله و چانک‌بندی فارسی بوده.

### اثر عملی تجزیهٔ پرسش روی کوردوس واقعی (۴۰ چانک از «جزوه.docx»)

پرسش: `نظام پولی کالایی و بازار`

| رتبه | یک پرسش چندبخشی | دو زیرپرسش + fusion |
|---|---|---|
| ۱ | #2 «…هر چیزی که مورد قبول عموم مردم واقع می‌شود…» | **#4 «قرن ۱۹ میلادی نظام یک فلزی نقره را داشتند…»** |
| ۲ | **#4 «قرن ۱۹ میلادی نظام یک فلزی نقره…»** | #2 «…هر چیزی که مورد قبول عموم مردم…» |
| ۳–۵ | #1، #3، #0 | #1، #3، #0 |

با یک embedding برای کل پرسش، «نظام پولی» و «بازار» شباهت‌شان با هم مخلوط می‌شد؛ با تجزیه، چانکی که دقیقاً «نظام پولی» را توضیح می‌دهد اول می‌آید و چانکِ «بازار» هم در فهرست می‌ماند.


### اثر عملی BM25 روی کوردوس واقعی (۲۷۸ چانک از دیتابیس خود پروژه)

پرسش: `hallucination model` — «model» در ۴۰ چانک هست، «hallucination» فقط در ۱ چانک.

| رتبه | TF-overlap قبلی | BM25 جدید |
|---|---|---|
| ۱ | regulations and standards… (rel 1.00) | regulations and standards… (rel 1.00) |
| ۲ | Orca: Progressive Learning… (rel 0.50) | **۲ Big-Bench Hard Results… (rel 0.58)** |
| ۳ | This is a test document… (rel 0.50) | **۳ Note on Hallucination and Tool Augmented LFMs (rel 0.51)** |
| ۴ | Orca learns from rich signals… (rel 0.50) | **•Hamid Palangi … analyzed hallu… (rel 0.50)** |

قبلاً چانک‌هایی که تنها «model» را داشتند با همان امتیاز ۰.۵ بالا می‌ماندند؛ حالا چانک‌های حاوی واژهٔ کم‌یاب «hallucination» بالا آمده‌اند — دقیقاً همان چیزی که تحلیل localGPT2 پیش‌بینی کرده بود.

