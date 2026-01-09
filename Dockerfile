# Dockerfile untuk API Server (lightweight, tanpa Puppeteer)
FROM node:22-slim

# Create app directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies (tanpa Puppeteer chromium)
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
RUN npm ci --only=production

# Copy source code
COPY src/ ./src/
COPY database/ ./database/

# Create screenshots directory (untuk serve static files)
RUN mkdir -p screenshots

# Expose port
EXPOSE 3333

# Default command
CMD ["node", "src/app.js"]
