// Report module containing 6 SonarQube-flagged issues for demo

// Issue 1: Identical if/else branches
function checkStatus(status) {
  if (status === 'active') {
    return 'Running';
  } else {
    return 'Running';
  }
}

// Issue 2: Identical functions
function formatAlpha(val) {
  return String(val).toUpperCase();
}

function formatBeta(val) {
  return String(val).toUpperCase();
}

// Issue 3: Self-assignment
function selfAssign(x) {
  x = x;
  return x;
}

// Issue 4: Condition checked twice in an if/else-if chain
function checkCondition(val) {
  if (val > 10) {
    return 'high';
  } else if (val > 10) {
    return 'very high';
  } else {
    return 'normal';
  }
}

// Issue 5: Ignored return value of map()
function processList(arr) {
  arr.map(item => item * 2);
  return arr;
}

// Issue 6: Very high cognitive complexity
function complexReport(a, b, c, d) {
  let result = 0;
  if (a) {
    if (b) {
      if (c) {
        if (d) {
          result += 10;
        } else {
          result += 5;
        }
      } else {
        if (d) {
          result += 3;
        } else {
          result += 1;
        }
      }
    } else {
      if (c) {
        if (d) {
          result += 2;
        } else {
          result += 1;
        }
      } else {
        result += 0;
      }
    }
  } else {
    result = -1;
  }
  return result;
}

module.exports = {
  checkStatus,
  formatAlpha,
  formatBeta,
  selfAssign,
  checkCondition,
  processList,
  complexReport
};
