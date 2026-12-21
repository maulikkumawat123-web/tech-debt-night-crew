const test = require('node:test');
const assert = require('node:assert');
const {
  checkStatus,
  formatAlpha,
  formatBeta,
  selfAssign,
  checkCondition,
  processList,
  complexReport
} = require('../src/report');

test('report functions work as expected', () => {
  assert.strictEqual(checkStatus('active'), 'Running');
  assert.strictEqual(checkStatus('inactive'), 'Running');

  assert.strictEqual(formatAlpha('test'), 'TEST');
  assert.strictEqual(formatBeta('test'), 'TEST');

  assert.strictEqual(selfAssign(42), 42);

  assert.strictEqual(checkCondition(15), 'high');
  assert.strictEqual(checkCondition(5), 'normal');

  const list = [1, 2, 3];
  const processed = processList(list);
  assert.deepStrictEqual(processed, [1, 2, 3]);

  assert.strictEqual(complexReport(true, true, true, true), 10);
  assert.strictEqual(complexReport(false, true, true, true), -1);
});
