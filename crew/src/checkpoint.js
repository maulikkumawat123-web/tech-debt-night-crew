const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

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
      return JSON.parse(data);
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
    for (const issue of state.issues) {
      // If stage was fixing or testing, the file might be half-fixed
      if ((issue.stage === 'fixing' || issue.stage === 'testing') && issue.file) {
        try {
          execSync(`git checkout -- "${issue.file}"`, { stdio: 'ignore', cwd: path.join(__dirname, '../..') });
        } catch (e) {}
        issue.stage = 'fetched';
      }
    }
    this.save(state);
  }
}

module.exports = { CheckpointManager };
