require("dotenv").config();
const express = require("express");
const { v4: uuidv4 } = require("uuid");
const { createChannel, QUEUE_NAME } = require("./rabbit");
const db = require("./db").db;
const { rateLimit } = require("express-rate-limit");
const path = require("path");
const fs = require("fs").promises;
const apiKey = require("./middleware/apikey");
const cors = require("cors");

async function startServer() {
  const app = express();

  // Trust proxy untuk rate limiter (jika di belakang reverse proxy/cloudflare)
  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: [
        process.env.ALLOWED_ORIGIN,
      ],
      // atau origin: '*' untuk allow semua (kurang aman)
    }),
  );

  const limiter = rateLimit({
    windowMs: 1 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error:
        "lu kalau pake api jangan brutal apa nigga, servernya kerja berat woi!",
    },
  });

  const { channel } = await createChannel();
  app.use(express.json(), limiter);

  app.post("/scan", apiKey.validateApiKey, async (req, res) => {
    const { rawUrl } = req.body;
    if (!rawUrl) return res.status(400).send({ error: "URL is required" });

    const url = rawUrl.toLowerCase();
    const jobId = uuidv4();

    // HYBRID: Always create job for full audit trail
    await db.query(
      "INSERT INTO analysis_jobs (job_id, url, status, created_at) VALUES (?, ?, ?, ?)",
      [jobId, url, "queued", new Date()]
    );

    // 1. Check if URL has existing completed results
    const existingResult = await checkExistingResults(url);
    if (existingResult) {
      // Update current job to completed immediately
      await db.query(
        "UPDATE analysis_jobs SET status = ?, result_id = ?, finished_at = ? WHERE job_id = ?",
        ["completed", existingResult.id, new Date(), jobId]
      );
      return res.json({ status: "completed", job_id: jobId });
    }

    // 2. Check if URL has existing job being processed (exclude current job)
    const existingJob = await checkExistingJob(url, jobId);
    if (existingJob) {
      // URL sedang diproses, skip queue (worker akan batch update semua jobs)
      return res.json({
        job_id: jobId,
        message: "URL is being analyzed",
      });
    }

    // 3. First job for this URL, send to queue
    const job = { url, jobId, createdAt: new Date() };
    channel.sendToQueue(QUEUE_NAME, Buffer.from(JSON.stringify(job)), {
      persistent: true,
    });

    res.json({ job_id: jobId });
  });

  // Endpoint to get results by jobId
  app.get("/results/:jobId", apiKey.validateApiKey, async (req, res) => {
    const { jobId } = req.params;
    if (!jobId) return res.status(400).send({ error: "jobId is required" });

    // check if jobId exists in DB
    const existJob = await db.query(
      "SELECT * FROM analysis_jobs WHERE job_id = ?",
      [jobId]
    );

    if (existJob[0].length === 0) {
      return res.status(404).send({ error: "jobId not found" });
    }

    // check if job has been completed
    const jobStatus = existJob[0][0].status;
    const isCompleted = jobStatus === "completed";

    if (jobStatus === "failed") {
      return res.json({
        status: "failed",
        error: existJob[0][0].error_message || "Job processing failed",
        job_id: jobId,
      });
    }

    if (!isCompleted) {
      return res.json({
        status: jobStatus,
        message: "Job is being processed",
      });
    }

    const [results] = await db.query(
      "SELECT aj.url, aj.status, r.raw_result, r.image, aj.created_at, aj.finished_at FROM analysis_jobs aj LEFT JOIN results r ON aj.result_id = r.id WHERE aj.job_id = ?",
      [jobId]
    );

    if (results[0].length === 0) {
      return res.status(404).send({ error: "Results not found" });
    }

    res.json({ status: "completed", result: results[0] });
  });

  app.get("/screenshots/:filename", async (req, res) => {
    const imagePath = path.join(
      __dirname,
      "../screenshots",
      req.params.filename
    );
    try {
      await fs.access(imagePath);
      return res.sendFile(imagePath);
    } catch (error) {
      return res.status(404).json({ error: "Screenshot not found" });
    }
  });

  app.listen(3333, () =>
    console.log("Producer running on localhost port 3333")
  );
}

// check if URL has existing results in DB
async function checkExistingResults(url) {
  const [existing] = await db.query(
    "SELECT id FROM results WHERE url = ? LIMIT 1",
    [url]
  );

  if (existing.length > 0) {
    return existing[0];
  }
  return null;
}

// check if URL has existing job being processed (exclude current job)
async function checkExistingJob(url, currentJobId) {
  const [pendingJobs] = await db.query(
    "SELECT job_id FROM analysis_jobs WHERE url = ? AND status = 'queued' AND job_id != ? LIMIT 1",
    [url, currentJobId]
  );

  if (pendingJobs.length > 0) {
    // Return job info yang sedang diproses
    return { job_id: pendingJobs[0].job_id };
  }

  return null;
}

startServer().catch((err) => {
  console.error("Failed to start server:", err.message || err);
  process.exit(1);
});
