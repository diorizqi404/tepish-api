-- ========================================
-- TEPISH Backend Database Schema
-- ========================================

-- 1. Create Database (skip jika sudah ada)
CREATE DATABASE IF NOT EXISTS tepish
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE tepish;

-- 2. Table: results
-- Menyimpan hasil analisis URL dari Gemini API
CREATE TABLE IF NOT EXISTS results (
  id INT AUTO_INCREMENT PRIMARY KEY,
  url VARCHAR(2048) NOT NULL,
  raw_result LONGTEXT,
  analyzed_at DATETIME NOT NULL,
  
  INDEX idx_url (url(255)),
  INDEX idx_analyzed_at (analyzed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Table: analysis_jobs
-- Menyimpan tracking semua job analysis (queued, completed, failed)
CREATE TABLE IF NOT EXISTS analysis_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  job_id VARCHAR(36) NOT NULL UNIQUE,
  url VARCHAR(2048) NOT NULL,
  status ENUM('queued', 'completed', 'failed') NOT NULL DEFAULT 'queued',
  result_id INT NULL,
  created_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  
  INDEX idx_job_id (job_id),
  INDEX idx_url (url(255)),
  INDEX idx_status (status),
  INDEX idx_created_at (created_at),
  
  FOREIGN KEY (result_id) REFERENCES results(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ========================================
-- Sample Queries untuk Testing
-- ========================================

-- Cek semua jobs
-- SELECT * FROM analysis_jobs ORDER BY created_at DESC LIMIT 10;

-- Cek semua results
-- SELECT * FROM results ORDER BY analyzed_at DESC LIMIT 10;

-- Cek job dengan hasil (JOIN)
-- SELECT 
--   aj.job_id,
--   aj.url,
--   aj.status,
--   aj.created_at,
--   aj.finished_at,
--   r.raw_result
-- FROM analysis_jobs aj
-- LEFT JOIN results r ON aj.result_id = r.id
-- WHERE aj.job_id = 'YOUR_JOB_ID_HERE';

-- Statistik jobs
-- SELECT 
--   status,
--   COUNT(*) as count,
--   AVG(TIMESTAMPDIFF(SECOND, created_at, finished_at)) as avg_duration_seconds
-- FROM analysis_jobs
-- WHERE finished_at IS NOT NULL
-- GROUP BY status;
