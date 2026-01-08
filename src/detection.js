const puppeteer = require("puppeteer");
const { URL } = require("url");
const https = require("https");
const path = require("path");
const fs = require("fs");
const axios = require("axios");
require("dotenv").config();

class Detection {
  constructor() {
    this.screenshotDir = path.join(__dirname, "../screenshots");
    // Pastikan folder screenshots ada
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir, { recursive: true });
    }
  }

  /**
   * Ambil screenshot dari URL menggunakan Puppeteer
   * @param {string} url - URL yang akan di-screenshot
   * @param {object} options - Opsi tambahan
   * @returns {Promise<{success: boolean, screenshotPath?: string, screenshotBase64?: string, error?: string, pageInfo?: object}>}
   */
  async captureScreenshot(url, options = {}) {
    const {
      width = 1920,
      height = 1080,
      fullPage = false,
      timeout = 30000,
      returnBase64 = true,
      userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    } = options;

    let browser = null;

    try {
      // Launch browser
      browser = await puppeteer.launch({
        headless: "new",
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-accelerated-2d-canvas",
          "--disable-gpu",
          "--window-size=1920,1080",
        ],
      });

      const page = await browser.newPage();

      // Set viewport
      await page.setViewport({ width, height });

      // Set user agent
      await page.setUserAgent(userAgent);

      // Collect page info
      const pageInfo = {
        finalUrl: null,
        title: null,
        redirects: [],
        hasLoginForm: false,
        hasSuspiciousElements: false,
        sslInfo: null,
        loadTime: 0,
      };

      // Track redirects during navigation
      page.on("response", (response) => {
        if (response.status() >= 300 && response.status() < 400) {
          pageInfo.redirects.push({
            from: response.url(),
            status: response.status(),
          });
        }
      });

      const startTime = Date.now();

      // Navigate to URL
      await page.goto(url, {
        waitUntil: "networkidle2",
        timeout: timeout,
      });

      pageInfo.loadTime = Date.now() - startTime;
      pageInfo.finalUrl = page.url();
      pageInfo.title = await page.title();

      // Check for login forms and suspicious elements
      pageInfo.hasLoginForm = await page.evaluate(() => {
        const forms = document.querySelectorAll("form");
        for (const form of forms) {
          const hasPassword = form.querySelector('input[type="password"]');
          const hasEmail = form.querySelector(
            'input[type="email"], input[name*="email"], input[name*="user"]'
          );
          if (hasPassword || hasEmail) return true;
        }
        return false;
      });

      // Check for suspicious elements
      pageInfo.hasSuspiciousElements = await page.evaluate(() => {
        const suspiciousKeywords = [
          "verify",
          "confirm",
          "update",
          "secure",
          "login",
          "signin",
          "account",
          "password",
          "credential",
        ];
        const bodyText = document.body?.innerText?.toLowerCase() || "";
        return suspiciousKeywords.some((keyword) => bodyText.includes(keyword));
      });

      // Generate filename
      const timestamp = Date.now();
      const sanitizedUrl = url.replace(/[^a-zA-Z0-9]/g, "_").substring(0, 50);
      const filename = `screenshot_${sanitizedUrl}_${timestamp}.png`;
      const screenshotPath = path.join(this.screenshotDir, filename);

      // Take screenshot
      const screenshotBuffer = await page.screenshot({
        path: screenshotPath,
        fullPage: fullPage,
        type: "png",
      });

      const result = {
        success: true,
        screenshotPath: screenshotPath,
        filename: filename,
        pageInfo: pageInfo,
      };

      // Return base64 if requested (untuk dikirim ke AI)
      if (returnBase64) {
        result.screenshotBase64 = screenshotBuffer.toString("base64");
      }

      return result;
    } catch (error) {
      return {
        success: false,
        error: error.message,
        errorType: error.name,
      };
    } finally {
      if (browser) {
        await browser.close();
      }
    }
  }

  /**
   * Ekstrak fitur-fitur dari URL untuk analisis phishing
   * @param {string} urlString - URL yang akan dianalisis
   * @returns {object} Fitur-fitur URL
   */
  extractUrlFeatures(urlString) {
    try {
      const urlObj = new URL(urlString);

      const features = {
        // Basic URL info
        protocol: urlObj.protocol,
        hostname: urlObj.hostname,
        pathname: urlObj.pathname,

        // Hitung panjang URL
        urlLength: urlString.length,
        hostnameLength: urlObj.hostname.length,
        pathLength: urlObj.pathname.length,

        // Hitung karakter khusus
        numDots: (urlObj.hostname.match(/\./g) || []).length,
        numHyphens: (urlObj.hostname.match(/-/g) || []).length,
        numUnderscores: (urlString.match(/_/g) || []).length,
        numSlashes: (urlObj.pathname.match(/\//g) || []).length,
        numDigits: (urlObj.hostname.match(/\d/g) || []).length,
        numSpecialChars: (urlString.match(/[@!#$%^&*()]/g) || []).length,

        // Hitung subdomain
        numSubdomains: urlObj.hostname.split(".").length - 2,

        // Pola mencurigakan
        hasIPAddress: /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(
          urlObj.hostname
        ),
        hasAtSymbol: urlString.includes("@"),
        hasDoubleSlash: urlObj.pathname.includes("//"),
        isHttps: urlObj.protocol === "https:",

        // Domain info
        tld: this.extractTLD(urlObj.hostname),
      };

      return features;
    } catch (error) {
      return {
        error: "Invalid URL",
        message: error.message,
      };
    }
  }

  extractTLD(hostname) {
    const parts = hostname.split(".");
    return parts[parts.length - 1];
  }

  /**
   * Get WHOIS information using APILayer
   * @param {string} domain - Domain to lookup
   * @returns {Promise<object>} WHOIS data
   */
  async getWhoisInfo(domain) {
    const apiKey = process.env.WHOIS_APILAYER_KEY;

    if (!apiKey) {
      console.warn("WHOIS_APILAYER_KEY not configured");
      return { error: "WHOIS API key not configured" };
    }

    try {
      // Extract domain from full URL if needed
      let cleanDomain = domain;
      try {
        const urlObj = new URL(domain);
        cleanDomain = urlObj.hostname;
      } catch {
        // Already a domain, not a URL
      }

      // Hapus www. jika ada
      cleanDomain = cleanDomain.replace(/^www\./, "");

      console.log(`🔍 Looking up WHOIS for: ${cleanDomain}`);

      const response = await axios.get(
        `https://api.apilayer.com/whois/query?domain=${encodeURIComponent(
          cleanDomain
        )}`,
        {
          headers: {
            apikey: apiKey,
          },
          timeout: 15000,
        }
      );

      const whoisData = response.data?.result || response.data;

      if (whoisData.error) {
        return {
          success: false,
          error: whoisData.error.message || "WHOIS lookup error",
        };
      }

      // Calculate domain age
      let domainAge = null;
      if (whoisData.creation_date) {
        const creationDate = new Date(whoisData.creation_date);
        const now = new Date();
        const ageInDays = Math.floor(
          (now - creationDate) / (1000 * 60 * 60 * 24)
        );
        const ageInMonths = Math.floor(ageInDays / 30);
        const ageInYears = Math.floor(ageInDays / 365);

        domainAge = {
          days: ageInDays,
          months: ageInMonths,
          years: ageInYears,
          isNew: ageInDays < 90, // Domain less than 3 months is considered new
          formatted:
            ageInYears > 0
              ? `${ageInYears} tahun ${ageInMonths % 12} bulan`
              : ageInMonths > 0
              ? `${ageInMonths} bulan ${ageInDays % 30} hari`
              : `${ageInDays} hari`,
        };
      }

      return {
        success: true,
        domain: whoisData.domain_name || cleanDomain,
        registrar: whoisData.registrar || "Unknown",
        creationDate: whoisData.creation_date || null,
        expirationDate: whoisData.expiration_date || null,
        updatedDate: whoisData.updated_date || null,
        nameServers: whoisData.name_servers || [],
        status: whoisData.status || [],
        dnssec: whoisData.dnssec || "unknown",
        whoisServer: whoisData.whois_server || null,
        emails: whoisData.emails || null,
        org: whoisData.org || null,
        country: whoisData.country || null,
        domainAge: domainAge,
      };
    } catch (error) {
      console.error("WHOIS lookup failed:", error.message);
      return {
        success: false,
        error: error.message,
        errorCode: error.response?.status || "UNKNOWN",
      };
    }
  }

  /**
   * Check SSL certificate info
   */
  async checkSSL(urlString) {
    return new Promise((resolve) => {
      try {
        const urlObj = new URL(urlString);

        // if (urlObj.protocol !== "https:") {
        //   resolve({ hasSSL: false, error: "Not HTTPS" });
        //   return;
        // }

        const options = {
          hostname: urlObj.hostname,
          port: 443,
          method: "GET",
          rejectUnauthorized: false,
        };

        const req = https.request(options, (res) => {
          const cert = res.socket.getPeerCertificate();

          if (cert && Object.keys(cert).length > 0) {
            resolve({
              hasSSL: true,
              valid: res.socket.authorized,
              issuer: cert.issuer,
              subject: cert.subject,
              validFrom: cert.valid_from,
              validTo: cert.valid_to,
              fingerprint: cert.fingerprint,
            });
          } else {
            resolve({ hasSSL: false, error: "No certificate" });
          }
        });

        req.on("error", (e) => {
          resolve({ hasSSL: false, error: e.message });
        });

        req.setTimeout(10000, () => {
          req.destroy();
          resolve({ hasSSL: false, error: "Timeout" });
        });

        req.end();
      } catch (error) {
        resolve({ hasSSL: false, error: error.message });
      }
    });
  }

  /**
   * Full analysis - combines all detection methods
   * Returns raw data for Gemini to analyze and score
   */
  async analyzeUrl(url) {
    // Normalisasi URL
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      url = "https://" + url;
    }

    const result = {
      url: url,
      timestamp: new Date().toISOString(),
      urlFeatures: null,
      sslInfo: null,
      whoisInfo: null,
      screenshot: null,
      filename: null,
    };

    console.log("📊 Extracting URL features...");
    // 1. Extract URL features
    result.urlFeatures = this.extractUrlFeatures(url);

    console.log("🔒 Checking SSL...");
    // 2. Check SSL
    result.sslInfo = await this.checkSSL(url);

    console.log("🔍 Looking up WHOIS...");
    // 3. Get WHOIS info
    result.whoisInfo = await this.getWhoisInfo(url);

    console.log("📸 Capturing screenshot...");
    // 4. Capture screenshot
    result.screenshot = await this.captureScreenshot(url, {
      returnBase64: true,
      timeout: 30000,
    });

    result.filename = result.screenshot.filename;

    // No manual risk scoring - let Gemini do the reasoning
    return result;
  }
}

module.exports = Detection;
