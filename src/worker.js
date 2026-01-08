require("dotenv").config();
const axios = require("axios");
const db = require("./db").db;
const { createChannel, QUEUE_NAME } = require("./rabbit");
const Detection = require("./detection");

// Initialize detection module
const detector = new Detection();

async function startWorker() {
  const { channel } = await createChannel();
  // Process one message at a time per worker for fair dispatch
  channel.prefetch(1);

  channel.consume(
    QUEUE_NAME,
    async (msg) => {
      if (!msg) return;

      const job = JSON.parse(msg.content.toString());
      console.log("Processing job:", job);

      try {
        // Simulate job processing
        const resultId = await analyzingUrl(job.url);
        console.log(
          "Analysis finished. resultId=",
          resultId,
          "jobId=",
          job.jobId
        );

        // Update current job
        await db.query(
          "UPDATE analysis_jobs SET status = ?, result_id = ?, finished_at = ? WHERE job_id = ?",
          ["completed", resultId, new Date(), job.jobId]
        );

        // Update all OTHER pending jobs with same URL (batch update for concurrent requests)
        const [updateResult] = await db.query(
          "UPDATE analysis_jobs SET status = ?, result_id = ?, finished_at = ? WHERE url = ? AND status = 'queued' AND job_id != ?",
          ["completed", resultId, new Date(), job.url, job.jobId]
        );

        if (updateResult.affectedRows > 0) {
          console.log(
            `Batch updated ${updateResult.affectedRows} other queued jobs for url=${job.url}`
          );
        }

        const elapsedTime = new Date() - new Date(job.createdAt);

        // Acknowledge message on success
        channel.ack(msg);
        console.log("Job completed:", job, "elapsedTimeMs=", elapsedTime);
      } catch (err) {
        console.error("Job failed:", err);
        const errorMsg = err.message || String(err);
        try {
          // Update current job to failed
          await db.query(
            "UPDATE analysis_jobs SET status = ?, error_message = ?, finished_at = ? WHERE job_id = ?",
            ["failed", errorMsg, new Date(), job.jobId]
          );

          // Batch update all OTHER queued jobs with same URL to failed
          const [failedBatch] = await db.query(
            "UPDATE analysis_jobs SET status = ?, error_message = ?, finished_at = ? WHERE url = ? AND status = 'queued' AND job_id != ?",
            ["failed", errorMsg, new Date(), job.url, job.jobId]
          );

          if (failedBatch.affectedRows > 0) {
            console.log(
              `Batch failed ${failedBatch.affectedRows} other queued jobs for url=${job.url}`
            );
          }
        } catch (dbErr) {
          console.error("Failed to update job status:", dbErr);
        }
        // Do not requeue to avoid poison-message loop (set to true if you want retry)
        channel.nack(msg, false, false);
      }
    },
    { noAck: false }
  );

  console.log("Worker is running and waiting for jobs...");
}

async function analyzingUrl(url) {
  // Step 1: Perform automated detection first
  console.log("📊 Running automated detection...");
  const detectionResult = await detector.analyzeUrl(url);
  
  console.log("Detection Result:", {
    hasWhois: detectionResult.whoisInfo?.success,
    domainAge: detectionResult.whoisInfo?.domainAge?.formatted,
    hasScreenshot: detectionResult.screenshot?.success
  });

  // Step 2: Build prompt with detection data + screenshot for Gemini
  const prompt = buildAnalysisPrompt(url, detectionResult);

  // Step 3: Call Gemini with screenshot if available
  let resultText;
  if (detectionResult.screenshot?.success && detectionResult.screenshot?.screenshotBase64) {
    console.log("🖼️ Sending screenshot to Gemini for visual analysis...");
    resultText = await fetchGeminiAnalysisWithImage(
      prompt, 
      detectionResult.screenshot.screenshotBase64,
      url
    );
  } else {
    console.log("📝 Sending text-only analysis to Gemini...");
    resultText = await fetchGeminiAnalysis(prompt, url);
  }

  const [res] = await db.query(
    "INSERT INTO results (url, raw_result, analyzed_at, image) VALUES (?, ?, ?, ?)",
    [url, resultText, new Date(), detectionResult.screenshot?.filename]
  );

  return res.insertId;
}

function buildAnalysisPrompt(url, detectionResult) {
  const features = detectionResult.urlFeatures || {};
  const ssl = detectionResult.sslInfo || {};
  const whois = detectionResult.whoisInfo || {};
  const pageInfo = detectionResult.screenshot?.pageInfo || {};

  return `Anda adalah AI Cyber Security Expert. Analisis URL berikut untuk menentukan skor keamanannya.

URL: ${url}

=== DATA DETEKSI OTOMATIS ===

🔍 FITUR URL:
- Protokol: ${features.protocol || 'N/A'}
- Hostname: ${features.hostname || 'N/A'}
- Path: ${features.pathname || '/'}
- Panjang URL: ${features.urlLength || 0} karakter
- Jumlah Subdomain: ${features.numSubdomains || 0}
- Jumlah Titik di Domain: ${features.numDots || 0}
- Menggunakan IP Address: ${features.hasIPAddress ? 'YA ⚠️' : 'Tidak'}
- Simbol @ dalam URL: ${features.hasAtSymbol ? 'YA ⚠️' : 'Tidak'}
- HTTPS: ${features.isHttps ? 'Ya ✓' : 'TIDAK ⚠️'}
- TLD: .${features.tld || 'N/A'}

🔒 SSL/TLS:
- Memiliki SSL: ${ssl.hasSSL ? 'Ya' : 'TIDAK ⚠️'}
- SSL Valid: ${ssl.valid ? 'Ya ✓' : 'TIDAK/Error ⚠️'}
- Issuer: ${ssl.issuer?.O || ssl.issuer?.CN || 'N/A'}
- Valid Dari: ${ssl.validFrom || 'N/A'}
- Valid Sampai: ${ssl.validTo || 'N/A'}

📋 WHOIS DATA:
${whois.success ? `
- Domain: ${whois.domain || 'N/A'}
- Registrar: ${whois.registrar || 'Unknown'}
- Tanggal Dibuat: ${whois.creationDate || 'N/A'}
- Umur Domain: ${whois.domainAge?.formatted || 'Unknown'} ${whois.domainAge?.isNew ? '⚠️ DOMAIN BARU!' : ''}
- Negara: ${whois.country || 'N/A'}
` : `- Error: ${whois.error || 'WHOIS lookup failed'}`}

📸 INFO HALAMAN:
- Judul Halaman: ${pageInfo.title || 'N/A'}
- URL Final: ${pageInfo.finalUrl || url}
- Ada Form Login: ${pageInfo.hasLoginForm ? 'YA ⚠️' : 'Tidak'}
- Elemen Mencurigakan: ${pageInfo.hasSuspiciousElements ? 'YA ⚠️' : 'Tidak'}

=== TUGAS ANDA ===
Lakukan analisis mendalam dan berikan **SAFETY SCORE** (Skor Keamanan).

PANDUAN PENILAIAN (SAFETY SCORE):
- Skor awal adalah 100 (Sangat Aman).
- KURANGI skor jika ditemukan indikator bahaya:
  - Domain baru (<90 hari) & TLD murah: -40 poin
  - Tidak ada HTTPS / SSL Invalid: -50 poin
  - Phishing visual (meniru brand): -60 poin
  - Form login di domain asing: -30 poin
  - IP Address raw: -20 poin

BERIKAN RESPONSE FORMAT JSON BERIKUT:
{
  "summary": {
    "risk_score": [ANGKA 0-100, INGAT: INI ADALAH SAFETY SCORE. 0=SANGAT BAHAYA, 100=SANGAT AMAN],
    "risk_label": "Aman" / "Mencurigakan" / "Bahaya",
    "confidence_level": "Persentase keyakinan AI (contoh: 95%)",
    "domain": "${features.hostname || 'N/A'}",
    "ip_address": "${features.hasIPAddress ? url : 'NONE'}",
    "scan_time": "${new Date().toLocaleString('id-ID')}"
  },
  "sections": [
    {
      "type": "url_structure",
      "title": "Struktur URL",
      "score": [0-100, High=Aman],
      "status": "AMAN" / "HATI-HATI" / "BAHAYA",
      "highlight_checks": [
        { "text": "Contoh: Domain valid", "icon": "check" },
        { "text": "Contoh: HTTPS aktif", "icon": "shield" }
      ],
      "full_report": {
        "Hostname": "${features.hostname || 'N/A'}",
        "Protokol": "${features.protocol || 'N/A'}",
        "Subdomain": "${features.numSubdomains || 0}"
      }
    },
    {
      "type": "domain_reputation",
      "title": "Reputasi Domain",
      "score": [0-100, High=Aman],
      "status": "AMAN" / "HATI-HATI" / "BAHAYA",
      "highlight_checks": [
        { "text": "Umur domain: ${whois.domainAge?.formatted || 'Unknown'}", "icon": "clock" },
        { "text": "SSL: ${ssl.valid ? 'Valid' : 'Invalid'}", "icon": "shield" }
      ],
      "full_report": {
        "Registrar": "${whois.registrar || 'Unknown'}",
        "Umur Domain": "${whois.domainAge?.formatted || 'Unknown'}",
        "SSL Issuer": "${ssl.issuer?.O || 'N/A'}"
      }
    },
    {
      "type": "website_content",
      "title": "Konten & Visual",
      "score": [0-100, High=Aman],
      "status": "AMAN" / "HATI-HATI" / "BAHAYA",
      "highlight_checks": [
        { "text": "Analisis Login Form", "icon": "layout" },
        { "text": "Analisis Branding", "icon": "image" }
      ],
      "full_report": {
        "Form Login": "${pageInfo.hasLoginForm ? 'Ada' : 'Tidak'}",
        "Judul Halaman": "${pageInfo.title || 'N/A'}",
        "Indikasi Tiru Brand": "Analisis AI"
      }
    },
    {
      "type": "social_engineering",
      "title": "Social Engineering",
      "score": [0-100, High=Aman],
      "status": "AMAN" / "HATI-HATI" / "BAHAYA",
      "highlight_checks": [
        { "text": "Nada Bahasa", "icon": "message" },
        { "text": "Urgensi", "icon": "alert" }
      ],
      "full_report": {
        "Nada Pesan": "Analisis AI",
        "Target Data": "Analisis AI"
      }
    }
  ],
  "recommendations": ["Saran 1", "Saran 2"],
  "cautionary_actions": ["Aksi 1", "Aksi 2"]
}

PENTING:
- Pastikan field JSON valid.
- Gunakan Bahasa Indonesia formal.
- Score summary dan sections harus selaras (High Score = Good/Safe).
`;
}

// Simple sleep helper for backoff
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTransientError(err) {
  const status = err?.response?.status;
  const code = err?.code;
  // Retry on HTTP 429/5xx or common network timeouts
  if (status && (status === 429 || (status >= 500 && status < 600)))
    return true;
  const transientCodes = new Set([
    "ECONNRESET",
    "ETIMEDOUT",
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNABORTED",
  ]);
  return transientCodes.has(code);
}

/**
 * Fetch Gemini analysis WITH IMAGE (screenshot)
 */
async function fetchGeminiAnalysisWithImage(prompt, imageBase64, urlForFallback) {
  const apiKey = process.env.GEMINI_API_KEY;
  const modelId = process.env.MODEL_ID || 'gemini-2.0-flash-exp';
  const GENERATE_CONTENT_API = "generateContent";

  console.log(`Using API key: ${apiKey?.substring(0, 10)}...`);
  console.log(`Using model: ${modelId} (with image)`);

  if (!apiKey || !modelId) {
    throw new Error("Missing GEMINI_API_KEY or MODEL_ID in environment");
  }

  const body = {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: prompt,
          },
          {
            inline_data: {
              mime_type: "image/png",
              data: imageBase64
            }
          }
        ],
      },
    ],
    generationConfig: {
      temperature: 1,
      maxOutputTokens: 8192,
    },
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:${GENERATE_CONTENT_API}?key=${encodeURIComponent(apiKey)}`;

  const MAX_TRIES = Number(process.env.API_RETRIES || 3);
  const BASE_DELAY_MS = Number(process.env.API_RETRY_BASE_MS || 5000);

  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const { data } = await axios.post(endpoint, body, {
        headers: { "Content-Type": "application/json" },
        timeout: 180000, // 3 minutes for image analysis
      });

      const parts = data?.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .map((p) => p?.text)
        .filter(Boolean)
        .join("");
      
      if (!text) {
        return JSON.stringify(data) || `Analysis result for ${urlForFallback} at ${new Date().toISOString()}`;
      }

      // Extract JSON from markdown code block (```json ... ```)
      const jsonBlockMatch = text.match(/```json\s*\n?([\s\S]*?)\n?```/);
      if (jsonBlockMatch) {
        const extracted = jsonBlockMatch[1].trim();
        try {
          JSON.parse(extracted);
          return extracted;
        } catch (e) {
          console.warn("Extracted JSON block is invalid, trying fallback");
        }
      }

      // Fallback: Try to find JSON starting with { and ending with }
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          JSON.parse(jsonMatch[0]);
          return jsonMatch[0];
        } catch (e) {
          console.warn("Found JSON-like content but invalid, returning raw text");
        }
      }

      console.warn("No valid JSON found in Gemini response, returning raw text");
      return text;
    } catch (err) {
      const transient = isTransientError(err);
      const isLast = attempt === MAX_TRIES;
      console.warn(
        `Gemini API call (with image) failed (attempt ${attempt}/${MAX_TRIES}). transient=${transient}.`,
        err.response?.data || err.message || err
      );
      if (!transient || isLast) {
        // Fallback to text-only analysis
        console.warn("Falling back to text-only analysis...");
        return await fetchGeminiAnalysis(prompt, urlForFallback);
      }

      const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), 15000);
      const jitter = Math.floor(Math.random() * 250);
      await sleep(delay + jitter);
    }
  }
}

async function fetchGeminiAnalysis(prompt, urlForFallback) {
  const apiKey = process.env.GEMINI_API_KEY;
  const modelId = process.env.MODEL_ID;
  const GENERATE_CONTENT_API = "generateContent";

  console.log(`Using API key: ${apiKey?.substring(0, 10)}...`); // Debug
  console.log(`Using model: ${modelId}`); // Debug

  if (!apiKey || !modelId) {
    throw new Error("Missing GEMINI_API_KEY or MODEL_ID in environment");
  }

  const body = {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: prompt,
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 2,
      thinkingConfig: {
        thinkingBudget: -1,
      },
    },
    tools: [{ urlContext: {} }, { googleSearch: {} }],
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:${GENERATE_CONTENT_API}?key=${encodeURIComponent(apiKey)}`;

  const MAX_TRIES = Number(process.env.API_RETRIES || 3);
  const BASE_DELAY_MS = Number(process.env.API_RETRY_BASE_MS || 5000);

  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const { data } = await axios.post(endpoint, body, {
        headers: { "Content-Type": "application/json" },
        timeout: 120000,
      });

      const parts = data?.candidates?.[0]?.content?.parts ?? [];
      const text = parts
        .map((p) => p?.text)
        .filter(Boolean)
        .join("");
      
      if (!text) {
        return JSON.stringify(data) || `Analysis result for ${urlForFallback} at ${new Date().toISOString()}`;
      }

      // Extract JSON from markdown code block (```json ... ```)
      const jsonBlockMatch = text.match(/```json\s*\n?([\s\S]*?)\n?```/);
      if (jsonBlockMatch) {
        const extracted = jsonBlockMatch[1].trim();
        try {
          JSON.parse(extracted); // Validate
          return extracted;
        } catch (e) {
          console.warn("Extracted JSON block is invalid, trying fallback");
        }
      }

      // Fallback: Try to find JSON starting with { and ending with }
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          JSON.parse(jsonMatch[0]);
          return jsonMatch[0];
        } catch (e) {
          console.warn("Found JSON-like content but invalid, returning raw text");
        }
      }

      // Last resort: return raw text
      console.warn("No valid JSON found in Gemini response, returning raw text");
      return text;
    } catch (err) {
      const transient = isTransientError(err);
      const isLast = attempt === MAX_TRIES;
      console.warn(
        `Gemini API call failed (attempt ${attempt}/${MAX_TRIES}). transient=${transient}.`,
        err.response?.data || err.message || err
      );
      if (!transient || isLast) {
        throw new Error(
          `Failed to fetch analysis from Gemini API after ${attempt} attempt(s): ${
            err.message || err
          }`
        );
      }

      // Exponential backoff with jitter
      const delay = Math.min(BASE_DELAY_MS * Math.pow(2, attempt - 1), 15000);
      const jitter = Math.floor(Math.random() * 250);
      await sleep(delay + jitter);
    }
  }
}

startWorker();
