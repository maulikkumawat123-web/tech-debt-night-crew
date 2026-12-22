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
let isSelfTestTester = args.includes('--selftest-tester');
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

function cleanModelOutput(rawOutput, originalContent) {
  if (typeof rawOutput !== 'string') {
    rawOutput = JSON.stringify(rawOutput || '');
  }

  // Strip markdown code fences
  let cleaned = rawOutput;
  const match = cleaned.match(/```(?:javascript|js)?\s([\s\S]*?)```/);
  if (match && match[1]) {
    cleaned = match[1];
  }
  cleaned = cleaned.trim();

  // Strip any first comment line that is just the file path
  const lines = cleaned.split(/\r?\n/);
  if (lines.length > 0) {
    const firstLine = lines[0].trim();
    if (firstLine.includes('/') || firstLine.includes('\\') || firstLine.endsWith('.js')) {
      if (firstLine.startsWith('//') || firstLine.startsWith('/*') || firstLine.startsWith('#')) {
        lines.shift();
        cleaned = lines.join('\n').trim();
      }
    }
  }

  // Reject checks
  if (!cleaned || cleaned.length < 20) {
    throw new Error('Output rejected: too short or empty (< 20 chars)');
  }
  if (cleaned.length < originalContent.length / 2) {
    throw new Error('Output rejected: shorter than half the original file content');
  }

  // Check node --check syntax on temp copy
  const tmpPath = path.join(osTempDir(), `check-${Date.now()}.js`);
  try {
    fs.writeFileSync(tmpPath, cleaned, 'utf8');
    const checkRes = spawnSync(process.execPath, ['--check', tmpPath], { encoding: 'utf8' });
    try { fs.unlinkSync(tmpPath); } catch (e) {}
    if (checkRes.status !== 0) {
      throw new Error(`Output rejected: failed node --check syntax validation (${checkRes.stderr})`);
    }
  } catch (syntaxErr) {
    try { fs.unlinkSync(tmpPath); } catch (e) {}
    throw syntaxErr;
  }

  return cleaned;
}

function osTempDir() {
  const os = require('os');
  return os.tmpdir();
}

function redactOutput(text) {
  if (typeof text !== 'string') text = String(text || '');
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey.length > 5) {
    text = text.replaceAll(apiKey, '[REDACTED_API_KEY]');
  }
  return text;
}

function runTester(rootDir, logger) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.GEMINI_API_KEY;

  const testResult = spawnSync(process.execPath, ['--test'], {
    cwd: path.join(rootDir, 'demo-app'),
    env: cleanEnv,
    timeout: 60000,
    encoding: 'utf8'
  });

  const outputLines = (testResult.stdout + '\n' + testResult.stderr).split(/\r?\n/).filter(Boolean);
  const last15 = outputLines.slice(-15).join('\n');
  const redactedLast15 = redactOutput(last15);

  logger.info(`Test execution - status: ${testResult.status}, signal: ${testResult.signal}, error: ${testResult.error}`);
  logger.info(`Last 15 lines of test output:\n${redactedLast15}`);

  return {
    status: testResult.status,
    signal: testResult.signal,
    error: testResult.error,
    outputLines,
    last15: redactedLast15,
    passed: testResult.status === 0
  };
}

async function runCrewLoop() {
  const rootDir = path.join(__dirname, '../..');

  if (isSelfTestTester) {
    logger.info('Running selftest-tester mode...');
    const result = runTester(rootDir, logger);
    console.log(`[SELFTEST-TESTER] Status: ${result.status}, Passed: ${result.passed}`);
    console.log(`[SELFTEST-TESTER] Last 15 lines:\n${result.last15}`);
    return;
  }

  verifyEnvironment();

  const checkpoint = checkpointManager.load();
  checkpointManager.restoreHalfFixedFiles(checkpoint);

  // Log startup resume status
  const issues = checkpoint.issues || [];
  if (issues.length === 0) {
    logger.info('Fresh start');
  } else {
    const committedCount = issues.filter(i => i.stage === 'committed').length;
    const failedCount = issues.filter(i => i.stage === 'failed').length;
    const pendingCount = issues.filter(i => i.stage !== 'committed' && i.stage !== 'failed').length;
    logger.info(`Resuming from checkpoint: ${committedCount} committed, ${failedCount} failed, ${pendingCount} pending`);
  }

  const omegaApp = createCrewApp(modelName, logger);

  const startTime = Date.now();
  const maxDurationMs = hoursLimit * 60 * 60 * 1000;
  let spawnFailCount = 0;

  logger.info(`Starting Tech Debt Crew main loop. Model: ${modelName}, Hours limit: ${hoursLimit}, Once: ${isOnce}`);

  while (true) {
    if (Date.now() - startTime > maxDurationMs) {
      logger.info('Reached hours limit. Exiting main loopتازگی.');
      break;
    }

    try {
      logger.info('Scout: Fetching open issues from SonarCloud...');
      let sonarIssues = [];
      try {
        sonarIssues = await fetchSonarCloudIssues(logger);
      } catch (err) {
        logger.error(`Error fetching issues: ${err.message}`);
      }

      logger.info(`Fetched ${sonarIssues.length} open issues from SonarCloud.`);

      if (!checkpoint.issues) checkpoint.issues = [];

      for (const issue of sonarIssues) {
        let existing = checkpoint.issues.find(i => i.key === issue.key);
        if (!existing) {
          checkpoint.issues.push({
            key: issue.key,
            message: issue.message,
            rule: issue.rule,
            severity: issue.severity,
            line: issue.line,
            file: issue.filePath,
            stage: 'fetched',
            attempts: 0,
            retries: 0,
            lastFailureOutput: null
          });
        }
      }
      checkpointManager.save(checkpoint);

      let pendingIssues = checkpoint.issues.filter(i => i.stage === 'fetched' || i.stage === 'fixing' || i.stage === 'testing');

      // If queue is otherwise empty, check if there are failed issues with retries < 3
      if (pendingIssues.length === 0) {
        const failedEligible = checkpoint.issues.filter(i => i.stage === 'failed' && (i.retries || 0) < 3);
        if (failedEligible.length > 0) {
          logger.info(`Queue empty. Retrying ${failedEligible.length} failed issues (retry count < 3). Waiting 30 minutes before retry...`);
          if (!isOnce) {
            await sleep(30 * 60 * 1000);
          }
          for (const fi of failedEligible) {
            fi.retries = (fi.retries || 0) + 1;
            fi.stage = 'fetched';
            checkpointManager.save(checkpoint);
          }
          pendingIssues = checkpoint.issues.filter(i => i.stage === 'fetched');
        }
      }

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
        logger.info('no key');
      }

      for (const issue of pendingIssues) {
        if (!apiKey) {
          logger.info(`no key, skipping issue ${issue.key} and waiting.`);
          if (isOnce) {
            logger.info('--once with no key: listing first issue log and exiting.');
            return;
          }
          continue;
        }

        if (!isValidIssueFile(issue.file)) {
          logger.error(`Invalid issue file path rejected: ${issue.file}`);
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
          continue;
        }

        const targetPath = path.join(rootDir, issue.file);
        if (!fs.existsSync(targetPath)) {
          logger.error(`File does not exist on disk: ${issue.file}`);
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
          continue;
        }

        // Run git checkout on that single file before each attempt/retry
        try {
          spawnSync('git', ['checkout', '--', issue.file], { cwd: rootDir, stdio: 'ignore' });
        } catch (e) {}

        let originalContent = '';
        try {
          const stats = fs.statSync(targetPath);
          if (stats.size > 20 * 1024) {
            logger.error(`Refusing file over 20 KB: ${issue.file} (${stats.size} bytes)`);
            issue.stage = 'failed';
            checkpointManager.save(checkpoint);
            continue;
          }
          originalContent = fs.readFileSync(targetPath, 'utf8');
        } catch (readErr) {
          logger.error(`Failed to read file ${issue.file}: ${readErr.message}`);
          continue;
        }

        issue.stage = 'fixing';
        checkpointManager.save(checkpoint);

        // Build Fixer prompt including previous test failure output if retrying
        let fixerPromptExtra = '';
        if (issue.lastFailureOutput) {
          fixerPromptExtra = `\n\nPrevious test failure output:\n${issue.lastFailureOutput}\nyour previous fix broke these tests; keep the original behaviour`;
        }

        let correctedContent = null;
        let modelAttempts = 0;
        const maxModelAttempts = 3;

        while (modelAttempts < maxModelAttempts && !correctedContent) {
          modelAttempts++;
          try {
            const crew = defineCrew({
              app: omegaApp,
              tasks: [
                {
                  id: 'scout-task',
                  agent: 'scout',
                  description: `Analyze issue key: {issueKey}, rule: {issueRule}, message: {issueMessage}, line: {issueLine}, file: {issueFile}`,
                  expectedOutput: `Issue analyzed`
                },
                {
                  id: 'fixer-task',
                  agent: 'fixer',
                  description: `Fix SonarCloud issue.
Issue Key: {issueKey}
Rule: {issueRule}
Message: {issueMessage}
Line: {issueLine}
File: {issueFile}
Complete Current File Content:
{fileContent}
{fixerPromptExtra}

Return ONLY the full corrected file content with no markdown and no explanation.`,
                  expectedOutput: `Full corrected file content`,
                  context: ['scout-task']
                },
                {
                  id: 'tester-task',
                  agent: 'tester',
                  description: `Verify tests pass for issue {issueKey} on file {issueFile}`,
                  expectedOutput: `Tests verified: {testStatus}`,
                  context: ['fixer-task']
                },
                {
                  id: 'reporter-task',
                  agent: 'reporter',
                  description: `Report fix for issue {issueKey} with summary: {changeSummary}`,
                  expectedOutput: `Report updated: {changeSummary}`,
                  context: ['tester-task']
                }
              ]
            });

            const crewResult = await crew.kickoff({
              issueKey: issue.key,
              issueRule: issue.rule || '',
              issueMessage: issue.message,
              issueLine: issue.line || 1,
              issueFile: issue.file,
              fileContent: originalContent,
              fixerPromptExtra: fixerPromptExtra,
              testStatus: 'Pending test execution',
              changeSummary: `Applied fix for ${issue.key}`
            });

            for (const taskRes of crewResult.tasks) {
              const outStr = typeof taskRes.output === 'string' ? taskRes.output : JSON.stringify(taskRes.output);
              const snippet = outStr.substring(0, 200);
              logger.info(`[OMEGA] Agent ${taskRes.agentId} output: ${snippet}`);
            }

            const fixerTaskRes = crewResult.tasks.find(t => t.agentId === 'fixer' || t.id === 'fixer-task');
            if (!fixerTaskRes || !fixerTaskRes.output) {
              throw new Error("Fixer agent returned no output");
            }

            correctedContent = cleanModelOutput(fixerTaskRes.output, originalContent);
          } catch (modelErr) {
            logger.warn(`Model generation attempt ${modelAttempts}/${maxModelAttempts} failed or rejected for issue ${issue.key}: ${modelErr.message}`);
            if (modelAttempts < maxModelAttempts) {
              logger.info(`Waiting 20 seconds before retrying model output for issue ${issue.key}...`);
              await sleep(20000);
            }
          }
        }

        if (!correctedContent) {
          logger.error(`Failed to get valid model output for issue ${issue.key} after ${maxModelAttempts} attempts. Resetting stage to fetched.`);
          issue.stage = 'fetched';
          checkpointManager.save(checkpoint);
          continue;
        }

        // Write file and log number of characters written
        fs.writeFileSync(targetPath, correctedContent, 'utf8');
        logger.info(`Wrote ${correctedContent.length} characters to ${issue.file}`);

        issue.stage = 'testing';
        checkpointManager.save(checkpoint);

        logger.info(`Tester: Running test execution for issue ${issue.key} on file ${issue.file}...`);
        const testResult = runTester(rootDir, logger);

        // Check if spawn itself failed (error set, ENOENT, or timeout)
        if (testResult.error || testResult.signal) {
          spawnFailCount++;
          logger.error(`Spawn failed or timed out (error: ${testResult.error}, signal: ${testResult.signal}). Restoring file.`);
          try {
            spawnSync('git', ['checkout', '--', issue.file], { cwd: rootDir });
          } catch (e) {}
          // Do NOT count an attempt
          issue.stage = 'fetched';
          checkpointManager.save(checkpoint);

          if (spawnFailCount >= 3) {
            logger.error('Stopped loop after 3 spawn errors.');
            process.exit(1);
          }
          continue;
        }

        // Count an attempt only after real npm test failure
        issue.attempts++;
        checkpointManager.save(checkpoint);

        if (testResult.passed) {
          const cleanKey = sanitizeIssueKey(issue.key);
          const commitMsg = `Fix SonarCloud issue ${cleanKey}`;
          logger.info(`Tests passed for issue ${issue.key}. Staging and committing locally.`);
          
          spawnSync('git', ['add', issue.file], { cwd: rootDir });
          spawnSync('git', ['commit', '-m', commitMsg], { cwd: rootDir });
          
          issue.stage = 'committed';
          issue.lastFailureOutput = null;
          checkpointManager.save(checkpoint);
          updateReporterReport(checkpoint, testResult);
        } else {
          logger.warn(`Tests failed for issue ${issue.key}. Restoring file ${issue.file}...`);
          issue.lastFailureOutput = testResult.last15;
          spawnSync('git', ['checkout', '--', issue.file], { cwd: rootDir });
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

function updateReporterReport(checkpoint, testResult) {
  const rootDir = path.join(__dirname, '../..');
  const reportPath = path.join(rootDir, 'report.md');
  const committedIssues = (checkpoint.issues || []).filter(i => i.stage === 'committed');

  const content = `# Tech Debt Night Crew - Fix Report

Generated at: ${new Date().toISOString()}

## Summary of Fixed Issues
Total Fixed: ${committedIssues.length}
Last Test Status: Passed (Exit status ${testResult.status})

${committedIssues.map(i => `- **${i.key}** (${i.severity}): ${i.message} [File: \`${i.file}\`]`).join('\n')}
`;

  fs.writeFileSync(reportPath, content, 'utf8');
  logger.info('Reporter: Updated report.md successfully with test results.');
}

if (require.main === module) {
  runCrewLoop().catch(err => {
    logger.error(`Fatal crew error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { runCrewLoop };
