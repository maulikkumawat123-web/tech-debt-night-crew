const { createOmega, agent, defineCrew } = require('@future-agi/omega-core');
const https = require('https');
const { spawnSync } = require('child_process');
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
      contents: [{ parts: [{ text: prompt }] }]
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
          const candidate = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
          resolve(candidate || null);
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

function createCrewApp(modelName, logger) {
  const scoutAgent = agent({
    id: 'scout',
    description: 'Scout agent that reads open issues from SonarCloud API',
    instructions: 'Fetch and list open issues from SonarCloud for project maulikkumawat123-web_tech-debt-night-crew.'
  });

  const fixerAgent = agent({
    id: 'fixer',
    description: 'Fixer agent that fixes code smells in demo-app/src/ using Gemini API',
    instructions: 'Analyze the given SonarCloud issue and apply a fix strictly inside demo-app/src/ files using Gemini API.'
  });

  const testerAgent = agent({
    id: 'tester',
    description: 'Tester agent that runs npm test, manages git checkout and git add for the specific file',
    instructions: 'Run npm test without GEMINI_API_KEY env var and with a 60s timeout. If tests fail, checkout the specific file. If tests pass, git add the specific file and commit locally.'
  });

  const reporterAgent = agent({
    id: 'reporter',
    description: 'Reporter agent that writes and updates report.md',
    instructions: 'Summarize all fixed issues into report.md.'
  });

  const app = createOmega({
    model: modelName || 'gemini-3.5-flash-lite',
    agents: [scoutAgent, fixerAgent, testerAgent, reporterAgent]
  });

  return app;
}

module.exports = {
  fetchSonarCloudIssues,
  callGeminiAPI,
  createCrewApp
};
