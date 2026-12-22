const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Logger } = require('./logger');
const { CheckpointManager } = require('./checkpoint');
const { fetchSonarCloudIssues, createCrewApp } = require('./agents');
const { defineCrew } = require('@future-agi/omega-core');

const logger = new Logger();
const checkpointManager = new CheckpointManager();

// Parse CLI args
const args = process.argv.slice(2);
let isOnce = args.includes('--once');
let hoursLimit = 6;
let modelName = 'gemini-3.5-flash-lite';

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--hours' && args[i+1]) {
    hoursLimit = parseFloat(args[i+1]);
  }
  if (args[i] === '--model' && args[i+1]) {
    modelName = args[i+1];
  }
}

function verifyEnvironment() {
  const rootDir = path.join(__dirname, '../..');
  try {
    const branchRes = spawnSync('git', ['branch', '--show-current'], { cwd: rootDir, encoding: 'utf8' });
    const branch = (branchRes.stdout || '').trim();
    if (branch !== 'night-shift') {
      logger.error(`Refusing to start: must be on branch 'night-shift', currently on '${branch}'.`);
      process.exit(1);
    }
    const statusRes = spawnSync('git', ['status', '--porcelain'], { cwd: rootDir, encoding: 'utf8' });
    const status = (statusRes.stdout || '').trim();
    if (status.length > 0) {
      logger.error('Refusing to start: git status is not clean.');
      process.exit(1);
    }
    logger.info('Environment verified: on branch night-shift with clean working tree.');
  } catch (e) {
    logger.error(`Environment check failed: ${e.message}`);
    process.exit(1);
  }
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isValidIssueFile(filePath) {
  const regex = /^demo-app\/src\/[A-Za-z0-9_.-]+\.js$/;
  return regex.test(filePath);
}

function sanitizeIssueKey(key) {
  return (key || '').replace(/[^A-Za-z0-9_:-]/g, '');
}

function extractFileContent(rawOutput) {
  if (typeof rawOutput !== 'string') {
    rawOutput = JSON.stringify(rawOutput || '');
  }
  // Remove markdown code fences if present
  const match = rawOutput.match(/```(?:javascript|js)?\s([\s\S]*?)```/);
  if (match && match[1]) {
    return match[1].trim();
  }
  return rawOutput.trim();
}

async function runCrewLoop() {
  verifyEnvironment();

  const rootDir = path.join(__dirname, '../..');
  const checkpoint = checkpointManager.load();
  checkpointManager.restoreHalfFixedFiles(checkpoint);

  const omegaApp = createCrewApp(modelName, logger);

  const startTime = Date.now();
  const maxDurationMs = hoursLimit * 60 * 60 * 1000;

  logger.info(`Starting Tech Debt Crew main loop. Model: ${modelName}, Hours limit: ${hoursLimit}, Once: ${isOnce}`);

  while (true) {
    if (Date.now() - startTime > maxDurationMs) {
      logger.info('Reached hours limit. Exiting main loop.');
      break;
    }

    try {
      logger.info('Scout: Fetching open issues from SonarCloud...');
      let issues = [];
      try {
        issues = await fetchSonarCloudIssues(logger);
      } catch (err) {
        logger.error(`Error fetching issues: ${err.message}`);
      }

      logger.info(`Fetched ${issues.length} open issues from SonarCloud.`);

      if (!checkpoint.issues) checkpoint.issues = [];

      for (const issue of issues) {
        let existing = checkpoint.issues.find(i => i.key === issue.key);
        if (!existing) {
          checkpoint.issues.push({
            key: issue.key,
            message: issue.message,
            rule: issue.rule,
            severity: issue.severity,
            file: issue.filePath,
            stage: 'fetched',
            attempts: 0
          });
        }
      }
      checkpointManager.save(checkpoint);

      const pendingIssues = checkpoint.issues.filter(i => i.stage === 'fetched' || i.stage === 'fixing' || i.stage === 'testing');

      if (pendingIssues.length === 0) {
        logger.info('No pending issues found. Queue is empty.');
        if (isOnce) {
          logger.info('--once flag set. Exiting after single pass.');
          break;
        }
        logger.info('Polling SonarCloud every 15 minutes. Heartbeat active...');
        await sleep(15 * 60 * 1000);
        continue;
      }

      logger.info(`Found ${pendingIssues.length} issues to process.`);

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        logger.info('no key, skipping');
      }

      for (const issue of pendingIssues) {
        if (!isValidIssueFile(issue.file)) {
          logger.error(`Invalid issue file path rejected: ${issue.file}`);
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
          continue;
        }

        if (issue.attempts >= 2) {
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
          logger.warn(`Issue ${issue.key} exceeded max attempts (2). Marked as failed.`);
          continue;
        }

        issue.attempts++;
        issue.stage = 'fixing';
        checkpointManager.save(checkpoint);

        // Define Omega crew for this issue
        const crew = defineCrew({
          app: omegaApp,
          tasks: [
            {
              id: 'scout-task',
              agent: 'scout',
              description: `Analyze SonarCloud issue {issueKey}: {issueMessage}`,
              expectedOutput: `Issue {issueKey} analyzed`
            },
            {
              id: 'fixer-task',
              agent: 'fixer',
              description: `Fix SonarCloud issue {issueMessage} in file {issueFile}. Return the full corrected file content for {issueFile}.`,
              expectedOutput: `Full corrected file content`,
              context: ['scout-task']
            },
            {
              id: 'tester-task',
              agent: 'tester',
              description: `Verify tests pass for issue {issueKey}`,
              expectedOutput: `Tests verified`,
              context: ['fixer-task']
            },
            {
              id: 'reporter-task',
              agent: 'reporter',
              description: `Report fix for issue {issueKey}`,
              expectedOutput: `Report updated`,
              context: ['tester-task']
            }
          ]
        });

        try {
          const crewResult = await crew.kickoff({
            issueKey: issue.key,
            issueFile: issue.file,
            issueMessage: issue.message
          });

          // Log each agent's real output (first 200 chars) from Omega result
          for (const taskRes of crewResult.tasks) {
            const outStr = typeof taskRes.output === 'string' ? taskRes.output : JSON.stringify(taskRes.output);
            const snippet = outStr.substring(0, 200);
            logger.info(`[OMEGA] Agent ${taskRes.agentId} output: ${snippet}`);
          }

          // Extract fixer output as corrected file content
          const fixerTaskRes = crewResult.tasks.find(t => t.agentId === 'fixer' || t.id === 'fixer-task');
          if (!fixerTaskRes || !fixerTaskRes.output) {
            throw new Error("Fixer agent returned no output");
          }

          const correctedContent = extractFileContent(fixerTaskRes.output);
          const targetPath = path.join(rootDir, issue.file);
          fs.writeFileSync(targetPath, correctedContent, 'utf8');

          issue.stage = 'testing';
          checkpointManager.save(checkpoint);

          logger.info(`Tester: Running tests for issue ${issue.key} on file ${issue.file}...`);
          
          const cleanEnv = { ...process.env };
          delete cleanEnv.GEMINI_API_KEY;

          const testResult = spawnSync('npm', ['test'], {
            cwd: path.join(rootDir, 'demo-app'),
            env: cleanEnv,
            timeout: 60000,
            encoding: 'utf8'
          });

          if (testResult.status === 0) {
            const cleanKey = sanitizeIssueKey(issue.key);
            const commitMsg = `Fix SonarCloud issue ${cleanKey}`;
            logger.info(`Tests passed for issue ${issue.key}. Staging and committing locally.`);
            
            spawnSync('git', ['add', issue.file], { cwd: rootDir });
            spawnSync('git', ['commit', '-m', commitMsg], { cwd: rootDir });
            
            issue.stage = 'committed';
            checkpointManager.save(checkpoint);
            updateReporterReport(checkpoint);
          } else {
            logger.warn(`Tests failed for issue ${issue.key}. Restoring file ${issue.file}...`);
            spawnSync('git', ['checkout', '--', issue.file], { cwd: rootDir });
            issue.stage = issue.attempts >= 2 ? 'failed' : 'fetched';
            checkpointManager.save(checkpoint);
          }
        } catch (crewErr) {
          logger.error(`Crew execution failed for issue ${issue.key}: ${crewErr.message}`);
          try {
            spawnSync('git', ['checkout', '--', issue.file], { cwd: rootDir });
          } catch (e) {}
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
        }
      }

      if (isOnce) {
        logger.info('Completed single run with --once flag.');
        break;
      }
    } catch (loopErr) {
      logger.error(`Main loop error: ${loopErr.message}`);
      await sleep(60000);
    }
  }

  logger.info('Tech Debt Crew run finished.');
}

function updateReporterReport(checkpoint) {
  const rootDir = path.join(__dirname, '../..');
  const reportPath = path.join(rootDir, 'report.md');
  const committedIssues = (checkpoint.issues || []).filter(i => i.stage === 'committed');

  const content = `# Tech Debt Night Crew - Fix Report

Generated at: ${new Date().toISOString()}

## Summary of Fixed Issues
Total Fixed: ${committedIssues.length}

${committedIssues.map(i => `- **${i.key}** (${i.severity}): ${i.message} [File: \`${i.file}\`]`).join('\n')}
`;

  fs.writeFileSync(reportPath, content, 'utf8');
  logger.info('Reporter: Updated report.md successfully.');
}

if (require.main === module) {
  runCrewLoop().catch(err => {
    logger.error(`Fatal crew error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { runCrewLoop };
