const { createOmega, agent, defineCrew } = require('@future-agi/omega-core');
const https = require('https');
const fs = require('fs');
const path = require('path');

function fetchSonarCloudIssues(logger) {
  return new Promise((resolve, reject) => {
    const url = 'https://sonarcloud.io/api/issues/search?componentKeys=maulikkumawat123-web_tech-debt-night-crew&statuses=OPEN,CONFIRMED';
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        logger.info(`SonarCloud API HTTP Status: ${res.statusCode}`);
        try {
          const parsed = JSON.parse(data);
          const rawIssues = parsed.issues || [];
          logger.info(`SonarCloud raw issue count: ${rawIssues.length}`);
          const projectKey = 'maulikkumawat123-web_tech-debt-night-crew';
          const issues = rawIssues.map(i => {
            let filePath = i.component || '';
            if (filePath.startsWith(projectKey + ':')) {
              filePath = filePath.substring(projectKey.length + 1);
            } else if (filePath.includes(':')) {
              filePath = filePath.split(':')[1];
            }
            return {
              key: i.key,
              message: i.message,
              severity: i.severity,
              component: i.component,
              rule: i.rule,
              line: i.line || 1,
              filePath: filePath
            };
          });
          resolve(issues);
        } catch (e) {
          logger.error(`Failed to parse SonarCloud response: ${e.message}`);
          resolve([]);
        }
      });
    }).on('error', err => {
      logger.error(`SonarCloud request error: ${err.message}`);
      resolve([]);
    });
  });
}

function callGeminiAPI(prompt, modelName, logger) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    logger.info('no key, skipping');
    return null;
  }

  return new Promise((resolve, reject) => {
    const data = JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        maxOutputTokens: 8192,
        temperature: 0.2
      }
    });

    const options = {
      hostname: 'generativelanguage.googleapis.com',
      path: `/v1beta/models/${modelName}:generateContent`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      }
    };

    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode !== 200) {
          logger.error(`Gemini API error status ${res.statusCode}`);
          resolve(null);
          return;
        }
        try {
          const parsed = JSON.parse(body);
          const candidate = parsed.candidates?.[0];
          const finishReason = candidate?.finishReason;
          const text = candidate?.content?.parts?.[0]?.text || '';
          logger.info(`Gemini finishReason: ${finishReason}, output length: ${text.length}`);
          if (finishReason !== 'STOP') {
            logger.warn(`Gemini output incomplete (finishReason: ${finishReason})`);
            resolve(null);
            return;
          }
          resolve(text);
        } catch (e) {
          resolve(null);
        }
      });
    });

    req.on('error', (err) => {
      logger.error(`Gemini API request error`);
      resolve(null);
    });

    req.write(data);
    req.end();
  });
}

function createGeminiModelProvider(modelName, logger) {
  return {
    id: modelName,
    supports: ["text"],
    generate: async (request) => {
      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        throw new Error("Missing GEMINI_API_KEY: no key, skipping");
      }

      const lastMessage = request.messages[request.messages.length - 1];
      const promptText = typeof lastMessage?.content === 'string'
        ? lastMessage.content
        : JSON.stringify(lastMessage?.content || '');

      const responseText = await callGeminiAPI(promptText, modelName, logger);
      if (!responseText) {
        throw new Error("Gemini API returned no content or incomplete response");
      }

      return {
        content: responseText
      };
    }
  };
}

function createCrewApp(modelName, logger) {
  const scoutAgent = agent({
    id: 'scout',
    model: modelName,
    description: 'Scout agent that reads open issues from SonarCloud API',
    instructions: 'Analyze the SonarCloud issue and prepare context.'
  });

  const fixerAgent = agent({
    id: 'fixer',
    model: modelName,
    description: 'Fixer agent that fixes code smells and returns the full corrected file content',
    instructions: 'You are an expert JavaScript developer. You will receive the issue key, rule, message, line number, file path, and COMPLETE current content of the file. Return ONLY the full corrected file content with no markdown and no explanation.'
  });

  const testerAgent = agent({
    id: 'tester',
    model: modelName,
    description: 'Tester agent that verifies test results',
    instructions: 'Review test execution status, test counts, and exit status.'
  });

  const reporterAgent = agent({
    id: 'reporter',
    model: modelName,
    description: 'Reporter agent that summarizes fixes into report.md',
    instructions: 'Summarize the applied fix and change results.'
  });

  const geminiProvider = createGeminiModelProvider(modelName, logger);

  const app = createOmega({
    model: modelName || 'gemini-3.5-flash-lite',
    providers: [geminiProvider],
    agents: [scoutAgent, fixerAgent, testerAgent, reporterAgent]
  });

  return app;
}

module.exports = {
  fetchSonarCloudIssues,
  callGeminiAPI,
  createCrewApp
};
