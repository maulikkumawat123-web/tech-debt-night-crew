const test = require('node:test');
const assert = require('node:assert');
const { TodoList } = require('../src/todo');

test('TodoList can add and complete todos', () => {
  const list = new TodoList();
  const todo = list.add('Buy milk', 'high');
  assert.strictEqual(todo.title, 'Buy milk');
  assert.strictEqual(todo.priority, 'high');
  assert.strictEqual(todo.completed, false);

  const completed = list.complete(todo.id);
  assert.strictEqual(completed, true);
  assert.strictEqual(list.todos[0].completed, true);
});

test('TodoList evaluatePriority computes priority scores correctly', () => {
  const list = new TodoList();
  const scoreHighUrgent = list.evaluatePriority({ priority: 'high', title: 'URGENT FIX' });
  assert.strictEqual(scoreHighUrgent, 30);

  const scoreMedium = list.evaluatePriority({ priority: 'medium', title: 'normal task' });
  assert.strictEqual(scoreMedium, 6);

  const scoreNull = list.evaluatePriority(null);
  assert.strictEqual(scoreNull, -1);
});

test('TodoList formatters work correctly', () => {
  const list = new TodoList();
  const todo = list.add('test task');
  const display = list.formatTodoForDisplay(todo);
  assert.match(display, /TEST TASK/);

  const archived = list.formatArchivedTodo(todo);
  assert.match(archived, /ARCHIVED ->/);
});

test('TodoList search and helper methods work', () => {
  const list = new TodoList();
  list.add('Learn Node.js');
  list.add('Learn Testing');

  const results = list.search('Testing');
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].title, 'Learn Testing');

  const parsed = list.parseMetadata('invalid-json');
  assert.deepStrictEqual(parsed, {});

  const validCount = list.isValidTodoCount();
  assert.strictEqual(validCount, undefined);
});
