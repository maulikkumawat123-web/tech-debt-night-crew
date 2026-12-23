const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function getGitPath() {
  if (process.env.GIT_EXE && fs.existsSync(process.env.GIT_EXE)) {
    return process.env.GIT_EXE;
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const candidates = [
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  throw new Error('Git executable not found in fixed locations (GIT_EXE, Program Files, LocalAppData)');
}

class CheckpointManager {
  constructor() {
    this.filePath = path.join(__dirname, '../checkpoint.json');
  }

  load() {
    if (!fs.existsSync(this.filePath)) {
      return { issues: [] };
    }
    try {
      const data = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(data);
      if (parsed && Array.isArray(parsed.issues)) {
        for (const iss of parsed.issues) {
          if (typeof iss.retries !== 'number') {
            iss.retries = 0;
          }
        }
      }
      return parsed;
    } catch (e) {
      return { issues: [] };
    }
  }

  save(state) {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {}
  }

  restoreHalfFixedFiles(state) {
    if (!state || !state.issues) return;
    const rootDir = path.join(__dirname, '../..');
    const gitExe = getGitPath();
    for (const issue of state.issues) {
      if ((issue.stage === 'fixing' || issue.stage === 'testing') && issue.file) {
        try {
          spawnSync(gitExe, ['checkout', '--', issue.file], { cwd: rootDir, stdio: 'ignore' });
        } catch (e) {}
        issue.stage = 'fetched';
      }
    }
    this.save(state);
  }
}

module.exports = { CheckpointManager, getGitPath };
