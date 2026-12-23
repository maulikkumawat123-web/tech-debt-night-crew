const fs = require('fs');
const path = require('path');

class Logger {
  constructor() {
    const logsDir = path.join(__dirname, '../logs');
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
    this.logFile = path.join(logsDir, `run-${dateStr}.txt`);
    this.lastHeartbeat = Date.now();
  }

  log(level, message) {
    const timestamp = new Date().toISOString();
    const cleanMsg = this.sanitize(message);
    const line = `[${timestamp}] [${level.toUpperCase()}] ${cleanMsg}\n`;
    process.stdout.write(line);
    try {
      fs.appendFileSync(this.logFile, line, 'utf8');
    } catch (e) {
      // Ignore write error
    }
    this.checkHeartbeat();
  }

  info(msg) { this.log('info', msg); }
  warn(msg) { this.log('warn', msg); }
  error(msg) { this.log('error', msg); }

  sanitize(text) {
    if (typeof text !== 'string') text = String(text);
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && apiKey.length > 5) {
      text = text.replaceAll(apiKey, '[REDACTED_API_KEY]');
    }
    return text;
  }

  checkHeartbeat() {
    const now = Date.now();
    if (now - this.lastHeartbeat >= 10 * 60 * 1000) {
      this.lastHeartbeat = now;
      const hbLine = `[${new Date().toISOString()}] [HEARTBEAT] Agent crew is alive and running.\n`;
      process.stdout.write(hbLine);
      try {
        fs.appendFileSync(this.logFile, hbLine, 'utf8');
      } catch (e) {}
    }
  }
}

module.exports = { Logger };
