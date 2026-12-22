const { createOmega, agent, defineCrew } = require('@future-agi/omega-core');
const https = require('https');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function fetchSonarCloudIssues() {
  return new Promise((resolve, reject) => {
    const url = 'https://sonarcloud.io/api/issues/search?componentKeys=maulikkumawat123-web_tech-debt-night-crew&severities=INFO,MINOR,MAJOR,CRITICAL,BLOCKER';
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          const issues = (parsed.issues || []).map(i => ({
            key: i.key,
            message: i.message,
            severity: i.severity,
            component: i.component,
            rule: i.rule,
            line: i.line || 1,
            filePath: mapComponentToFile(i.component)
          }));
          resolve(issues);
        } catch (e) {
          resolve([]);
        }
      });
    }).on('error', err => {
      resolve([]);
    });
  });
}

function mapComponentToFile(component) {
  // Map SonarCloud component key to repo file path under demo-app/src/
  if (component && component.includes('report.js')) {
    return 'demo-app/src/report.js';
  }
  return 'demo-app/src/todo.js';
}

function createCrewApp(modelName) {
  const scoutAgent = agent({
    id: 'scout',
    description: 'Scout agent that reads open issues from SonarCloud API',
    instructions: 'Fetch and list open issues from SonarCloud for project maulikkumawat123-web_tech-debt-night-crew.'
  });

  const fixerAgent = agent({
    id: 'fixer',
    description: 'Fixer agent that fixes code smells in demo-app/src/ using Gemini',
    instructions: 'Analyze the given SonarCloud issue and apply a fix strictly inside demo-app/src/ files. Never log or output any API keys or environment variables.'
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
  createCrewApp
};
