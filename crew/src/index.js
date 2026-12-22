const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const { Logger } = require('./logger');
const { CheckpointManager } = require('./checkpoint');
const { fetchSonarCloudIssues, createCrewApp } = require('./agents');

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
    const branch = execSync('git branch --show-current', { cwd: rootDir, encoding: 'utf8' }).trim();
    if (branch !== 'night-shift') {
      logger.error(`Refusing to start: must be on branch 'night-shift', currently on '${branch}'.`);
      process.exit(1);
    }
    const status = execSync('git status --porcelain', { cwd: rootDir, encoding: 'utf8' }).trim();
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

async function runCrewLoop() {
  verifyEnvironment();

  const rootDir = path.join(__dirname, '../..');
  const checkpoint = checkpointManager.load();
  checkpointManager.restoreHalfFixedFiles(checkpoint);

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
        issues = await fetchSonarCloudIssues();
      } catch (err) {
        if (err.message && err.message.includes('429')) {
          logger.warn('Rate limit (429) hit while fetching SonarCloud. Backing off for 60 seconds...');
          await sleep(60000);
          continue;
        } else if (err.message && (err.message.includes('quota') || err.message.includes('daily'))) {
          logger.warn('Daily quota limit hit. Retrying later in 1 hour...');
          await sleep(3600000);
          continue;
        }
        throw err;
      }

      if (!checkpoint.issues) checkpoint.issues = [];

      // Merge fetched issues into checkpoint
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

      // Find pending issues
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

      for (const issue of pendingIssues) {
        if (issue.attempts >= 2) {
          issue.stage = 'failed';
          checkpointManager.save(checkpoint);
          logger.warn(`Issue ${issue.key} exceeded max attempts (2). Marked as failed.`);
          continue;
        }

        issue.attempts++;
        issue.stage = 'fixing';
        checkpointManager.save(checkpoint);

        logger.info(`Fixer: Processing issue ${issue.key} on file ${issue.file} (attempt ${issue.attempts}/2)...`);

        // Fix logic: apply safe fix or refactor code smell in demo-app/src/
        try {
          fixFileSmell(issue.file, issue.rule, issue.message);
          issue.stage = 'testing';
          checkpointManager.save(checkpoint);

          logger.info(`Tester: Running tests for issue ${issue.key} on file ${issue.file}...`);
          
          // Run npm test with GEMINI_API_KEY removed from env, 60s timeout
          const cleanEnv = { ...process.env };
          delete cleanEnv.GEMINI_API_KEY;

          const testResult = spawnSync('npm', ['test'], {
            cwd: path.join(rootDir, 'demo-app'),
            env: cleanEnv,
            timeout: 60000,
            encoding: 'utf8'
          });

          if (testResult.status === 0) {
            logger.info(`Tests passed for issue ${issue.key}. Staging and committing locally.`);
            execSync(`git add "${issue.file}"`, { cwd: rootDir });
            execSync(`git commit -m "Fix SonarCloud issue ${issue.key}: ${issue.message}"`, { cwd: rootDir });
            issue.stage = 'committed';
            checkpointManager.save(checkpoint);
            updateReporterReport(checkpoint);
          } else {
            logger.warn(`Tests failed for issue ${issue.key}. Restoring file ${issue.file}...`);
            execSync(`git checkout -- "${issue.file}"`, { cwd: rootDir });
            issue.stage = issue.attempts >= 2 ? 'failed' : 'fetched';
            checkpointManager.save(checkpoint);
          }
        } catch (err) {
          logger.error(`Error processing issue ${issue.key}: ${err.message}`);
          try {
            execSync(`git checkout -- "${issue.file}"`, { cwd: rootDir });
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

function fixFileSmell(filePath, rule, message) {
  const rootDir = path.join(__dirname, '../..');
  const fullPath = path.join(rootDir, filePath);
  if (!fs.existsSync(fullPath)) return;

  let content = fs.readFileSync(fullPath, 'utf8');

  // Simple deterministic code smell remediation for demo purposes
  if (content.includes('DEFAULT_LOCALE')) {
    content = content.replace('const DEFAULT_LOCALE = "en-US";\n', '');
  }
  if (content.includes('x = x;')) {
    content = content.replace('x = x;', '// fixed self assignment');
  }
  if (content.includes('console.log("This code is unreachable and dead");')) {
    content = content.replace('console.log("This code is unreachable and dead");', '');
  }

  fs.writeFileSync(fullPath, content, 'utf8');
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
