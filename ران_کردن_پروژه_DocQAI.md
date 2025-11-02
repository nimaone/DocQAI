# راهنمای ران کردن پروژه DocQAI

## معرفی پروژه
DocQAI یک پروژه فول‌استک است که شامل یک frontend (React + Vite + TypeScript) و یک backend (Node.js + Express) می‌باشد. این پروژه برای کار با اسناد و هوش مصنوعی طراحی شده است.

## پیش‌نیازها
قبل از شروع، اطمینان حاصل کنید که موارد زیر نصب شده‌اند:

- **Node.js** (نسخه 16 یا بالاتر)
- **npm** (مدیر بسته Node.js)

برای بررسی نسخه‌ها:
```bash
node --version
npm --version
```

## نصب و راه‌اندازی

### 1. نصب dependencies
برای نصب تمام dependency های پروژه، از دستور زیر استفاده کنید:

```bash
npm install
```

این دستور به طور خودکار dependencies هر دو client و server را نصب می‌کند.

### 2. اجرای پروژه

#### روش اول: ران کردن همزمان Client و Server
```bash
npm start
```

یا
```bash
npm run start
```

#### روش دوم: ران کردن جداگانه

**ران کردن فقط Client:**
```bash
npm run client
```
- آدرس: `http://localhost:5173` (پیش‌فرض Vite)

**ران کردن فقط Server:**
```bash
npm run server
```
- آدرس: `http://localhost:3000` (پیش‌فرض Express)

## اسکریپت‌های موجود

| اسکریپت | توضیحات |
|---------|---------|
| `npm start` | ران کردن همزمان client و server |
| `npm run client` | ران کردن فقط client |
| `npm run server` | ران کردن فقط server |
| `npm run debug` | ران کردن با حالت debug |
| `npm run client-install` | نصب dependencies client |
| `npm run server-install` | نصب dependencies server |

## ساختار پروژه

```
DocQAI/
├── client/                 # Frontend (React + Vite + TypeScript)
│   ├── src/
│   │   ├── components/     # کامپوننت‌های React
│   │   ├── pages/          # صفحات اپلیکیشن
│   │   ├── hooks/          # Custom hooks
│   │   ├── lib/            # Utility functions
│   │   └── api/            # API calls
│   ├── package.json
│   └── vite.config.ts
├── server/                 # Backend (Node.js + Express)
│   ├── routes/             # مسیرهای API
│   ├── services/           # سرویس‌های business logic
│   ├── models/             # مدل‌های داده
│   ├── db/                 # پایگاه داده
│   ├── uploads/            # فایل‌های آپلود شده
│   └── server.js
├── package.json            # Root package.json
└── README.md
```

## وابستگی‌های اصلی

### Client Dependencies
- **React** ^18.3.1 - کتابخانه UI
- **Vite** ^7.1.1 - ابزار build و development server
- **TypeScript** ~5.6.2 - زبان تایپ‌استاتیک
- **Tailwind CSS** ^3.4.15 - فریمورک CSS
- **Radix UI** - کامپوننت‌های UI آماده
- **React Router** ^7.0.1 - routing library
- **Axios** ^1.7.8 - HTTP client

### Server Dependencies
- **Express** ^4.18.2 - web framework
- **SQLite3** ^5.1.7 - پایگاه داده
- **Multer** ^2.0.1 - upload middleware
- **PDF-parse** ^1.1.1 - پردازش فایل‌های PDF
- **OpenAI** ^4.63.0 - integration with OpenAI API
- **Anthropic SDK** ^0.27.3 - integration with Anthropic API
- **JSON Web Token** ^9.0.2 - authentication

## عیب‌یابی مشکلات رایج

### مشکل: Port already in use
اگر با خطای "Port already in use" مواجه شدید:
```bash
# Kill process using port 3000 (server)
npx kill-port 3000

# Kill process using port 5173 (client)
npx kill-port 5173
```

### مشکل: Module not found
```bash
# Clean install
rm -rf node_modules package-lock.json
npm install
```

### مشکل: Client build errors
```bash
cd client
npm install
npm run dev
```

### مشکل: Server connection errors
بررسی کنید که فایل `.env` در پوشه `server` وجود داشته باشد و متغیرهای محیطی درست تعریف شده باشند.

## متغیرهای محیطی
در پوشه `server`، فایل `.env` را ایجاد کنید و متغیرهای زیر را تعریف کنید:

```env
# Database
DB_PATH=./data/docqai.sqlite3

# OpenAI API
OPENAI_API_KEY=your_openai_api_key_here

# Anthropic API
ANTHROPIC_API_KEY=your_anthropic_api_key_here

# JWT Secret
JWT_SECRET=your_jwt_secret_here

# Server Configuration
PORT=3000
```

## نکات مهم
1. **ترتیب اجرا:** ابتدا server ران شود، سپس client
2. **Database:** فایل SQLite در پوشه `server/data/` قرار دارد
3. **Uploads:** فایل‌های آپلود شده در پوشه `server/uploads/` ذخیره می‌شوند
4. **CORS:** سرور برای localhost:5173 کانفیگ شده است

## اتصال به پایگاه داده
پروژه از SQLite استفاده می‌کند. فایل پایگاه داده در مسیر زیر قرار دارد:
`server/data/docqai.sqlite3`

برای مشاهده جداول می‌توانید از SQLite Browser یا سایر ابزارهای مدیریت SQLite استفاده کنید.

## توسعه و Debug
برای ران کردن در حالت debug:
```bash
npm run debug
```

سپس می‌توانید در VS Code یا سایر IDE ها به پروسس متصل شوید.

## مشارکت در توسعه
1. تغییرات خود را در branch جداگانه انجام دهید
2. قبل از push کردن، کد را تست کنید
3. فایل‌های حساس (مثل .env) را در .gitignore قرار دهید