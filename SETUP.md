# TEPISH Backend - Setup Guide

Panduan lengkap setup project dari awal untuk development.

---

## Prerequisites

### 1. Install Dependencies
- **Node.js** v18+ ([Download](https://nodejs.org/))
- **MySQL** 8.0+ ([Download](https://dev.mysql.com/downloads/mysql/))
- **RabbitMQ** 3.x+ ([Download](https://www.rabbitmq.com/download.html))

Atau gunakan **Docker** untuk RabbitMQ & MySQL (recommended):
```powershell
docker run -d --name rabbitmq -p 5672:5672 -p 15672:15672 rabbitmq:3-management
docker run -d --name mysql -p 3306:3306 -e MYSQL_ROOT_PASSWORD=yourpass -e MYSQL_DATABASE=tepish mysql:8
```

---

## Setup Step-by-Step

### 1. Clone & Install Node Packages

```powershell
cd D:\coding\TEPISH\backend
npm install
```

**Packages yang dibutuhkan:**
- express
- express-rate-limit
- amqplib (RabbitMQ client)
- mysql2 (MySQL client)
- axios (HTTP client untuk Gemini API)
- uuid (Generate job ID)
- dotenv (Environment variables)

Jika ada yang kurang:
```powershell
npm install express express-rate-limit amqplib mysql2 axios uuid dotenv
```

---

### 2. Setup MySQL Database

#### A. Buat Database & Tables

**Opsi 1 - Via MySQL CLI:**
```powershell
mysql -u root -p < database\schema.sql
```

**Opsi 2 - Via MySQL Workbench / phpMyAdmin:**
1. Buka file `database/schema.sql`
2. Copy semua query
3. Paste dan execute di query editor

**Opsi 3 - Manual via Terminal:**
```powershell
mysql -u root -p
```
Lalu di MySQL prompt:
```sql
source D:/coding/TEPISH/backend/database/schema.sql
```

#### B. Verifikasi Database

```sql
USE tepish;
SHOW TABLES;
-- Output: analysis_jobs, results

DESCRIBE analysis_jobs;
DESCRIBE results;
```

---

### 3. Setup RabbitMQ

#### A. Install & Start RabbitMQ

**Windows (via Chocolatey):**
```powershell
choco install rabbitmq
rabbitmq-server
```

**Docker (Recommended):**
```powershell
docker run -d --name rabbitmq -p 5672:5672 -p 15672:15672 -e RABBITMQ_DEFAULT_USER=dev404 -e RABBITMQ_DEFAULT_PASS=zxcv0000 rabbitmq:management-alpine
```

#### B. Verifikasi RabbitMQ

1. **Cek service jalan:**
   ```powershell
   # Windows
   rabbitmqctl status
   
   # Docker
   docker ps | Select-String rabbitmq
   ```

2. **Akses Management UI:**
   - Buka browser: http://localhost:15672
   - Login: `guest` / `guest` (atau `dev404` / `zxcv0000` jika pakai Docker)

3. **Cek Queue:**
   - Setelah app jalan, queue `psh-jobs` akan muncul di tab "Queues"

---

### 4. Configure Environment Variables

Buat/edit file `.env` di root project:

```env
# RabbitMQ Connection
RABBIT_URL=amqp://guest:guest@localhost:5672
# Atau jika pakai Docker dengan custom user:
# RABBIT_URL=amqp://dev404:zxcv0000@localhost:5672

# MySQL Connection
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=yourpassword
DB_NAME=tepish

# Gemini API
GEMINI_API_KEY=YOUR_GEMINI_API_KEY_HERE
MODEL_ID=gemini-2.0-flash-exp

# API Retry Config (optional)
API_RETRIES=3
API_RETRY_BASE_MS=3000
```

**Penting:**
- Ganti `DB_PASSWORD` dengan password MySQL kamu
- Ganti `GEMINI_API_KEY` dengan API key dari [Google AI Studio](https://aistudio.google.com/app/apikey)
- Ganti `RABBIT_URL` sesuai setup RabbitMQ kamu

---

### 5. Test Connections

#### Test MySQL Connection:
```powershell
node -e "require('dotenv').config(); const db = require('./src/db').db; db.query('SELECT 1+1 AS result').then(([r]) => console.log('MySQL OK:', r[0])).catch(e => console.error('MySQL Error:', e.message))"
```

#### Test RabbitMQ Connection:
```powershell
node -e "require('dotenv').config(); require('./src/rabbit').createChannel().then(() => console.log('RabbitMQ OK')).catch(e => console.error('RabbitMQ Error:', e.message))"
```

---

## Running the Application

### 1. Start Producer (HTTP API Server)

Terminal 1:
```powershell
node src/app.js
```

Output yang diharapkan:
```
Producer running on localhost port 3000
```

### 2. Start Worker (Background Job Processor)

Terminal 2:
```powershell
node src/worker.js
```

Output yang diharapkan:
```
Worker is running and waiting for jobs...
```

**Tips:** Untuk production, jalankan multiple workers:
```powershell
# Terminal 2
node src/worker.js

# Terminal 3
node src/worker.js

# Terminal 4
node src/worker.js
```

---

## Testing the API

### 1. Submit Job

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:3000/test-jobs `
  -Body (@{ rawUrl = "https://example.com" } | ConvertTo-Json) `
  -ContentType "application/json"
```

Response:
```json
{
  "status": "sedang queued",
  "job": {
    "url": "https://example.com",
    "jobId": "5241282c-2c61-49cb-aab3-e7af4881e3fd",
    "createdAt": "2026-01-05T10:30:00.000Z"
  }
}
```

### 2. Check Job Status

```powershell
Invoke-RestMethod -Method Get -Uri http://localhost:3000/results/5241282c-2c61-49cb-aab3-e7af4881e3fd
```

Response (jika masih processing):
```json
{
  "status": "queued",
  "message": "Job is not completed yet"
}
```

Response (jika selesai):
```json
{
  "status": "completed",
  "result": {
    "url": "https://example.com",
    "status": "completed",
    "raw_result": "...",
    "created_at": "...",
    "finished_at": "..."
  }
}
```

---

## Troubleshooting

### Error: "ECONNREFUSED" saat start app

**Penyebab:** RabbitMQ atau MySQL tidak jalan

**Solusi:**
- Cek RabbitMQ: `rabbitmqctl status` atau `docker ps`
- Cek MySQL: `mysql -u root -p -e "SELECT 1"`
- Cek `.env` file sudah benar

### Error: "Incorrect datetime value"

**Penyebab:** Passing timestamp number ke kolom DATETIME

**Solusi:** Sudah fixed di kode, gunakan `new Date()` bukan `Date.now()`

### Error: "Table doesn't exist"

**Penyebab:** Database belum dibuat

**Solusi:** Jalankan `database/schema.sql`

### Worker tidak proses job

**Cek:**
1. Worker jalan: `node src/worker.js` harus print "Worker is running..."
2. Queue ada message: Buka http://localhost:15672 → Queues → `psh-jobs`
3. Log error di console worker

---

## Monitoring

### RabbitMQ Management UI
- URL: http://localhost:15672
- Default login: `guest` / `guest`
- Lihat queue `psh-jobs`, message count, rate, dll.

### Database Queries

**Cek job terakhir:**
```sql
SELECT * FROM analysis_jobs ORDER BY created_at DESC LIMIT 10;
```

**Statistik status:**
```sql
SELECT status, COUNT(*) as count 
FROM analysis_jobs 
GROUP BY status;
```

**Rata-rata waktu proses:**
```sql
SELECT AVG(TIMESTAMPDIFF(SECOND, created_at, finished_at)) as avg_seconds
FROM analysis_jobs
WHERE status = 'completed';
```

---

## Production Checklist

- [ ] Gunakan user MySQL bukan root
- [ ] Set strong password untuk RabbitMQ
- [ ] Simpan credentials di secret manager (bukan `.env` di repo)
- [ ] Enable RabbitMQ SSL/TLS
- [ ] Setup MySQL dengan connection pooling (sudah ada di `db.js`)
- [ ] Monitor queue depth dan error rate
- [ ] Setup auto-restart untuk producer & worker (PM2, systemd, Docker)
- [ ] Implement health check endpoint
- [ ] Setup logging ke file (Winston, Pino)

---

## Next Steps

1. **Add more endpoints** (list jobs, cancel job, dll.)
2. **Implement retry dengan DLQ** untuk job yang gagal
3. **Add authentication** (JWT, API key)
4. **Dockerize** the whole stack (Docker Compose)
5. **Add tests** (Jest, Mocha)

---

**Need help?** Check `src/app.js` dan `src/worker.js` untuk detail implementasi.
