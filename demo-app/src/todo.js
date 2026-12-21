// Todo List Library with intentional code smells for SonarQube demonstration

const DEFAULT_LOCALE = "en-US"; // Smell 1: Unused local variable

class TodoList {
  constructor() {
    this.todos = [];
    this.nextId = 1;
  }

  add(title, priority = "medium") {
    // Smell 7: Direct parameter re-assignment
    title = title ? title.trim() : "";
    if (!title) {
      throw new Error("Title cannot be empty");
    }

    const todo = {
      id: this.nextId++,
      title: title,
      completed: false,
      priority: priority,
      createdAt: new Date().toISOString()
    };
    this.todos.push(todo);
    return todo;
  }

  complete(id) {
    for (let i = 0; i < this.todos.length; i++) {
      if (this.todos[i].id === id) {
        // Smell 4: Redundant boolean literals
        if (this.todos[i].completed === true) {
          return true;
        } else {
          this.todos[i].completed = true;
          return true;
        }
      }
    }
    return false;
  }

  // Smell 3: High cognitive & cyclomatic complexity
  evaluatePriority(task) {
    let score = 0;
    if (task) {
      if (task.priority) {
        if (task.priority === "high") {
          score += 10;
          if (task.title && task.title.includes("URGENT")) {
            score += 20;
          } else {
            score += 5;
          }
        } else if (task.priority === "medium") {
          score += 5;
          if (task.title && task.title.includes("soon")) {
            score += 3;
          } else {
            score += 1;
          }
        } else {
          score += 1;
        }
      } else {
        score += 0;
      }
    } else {
      score = -1;
    }
    return score;
  }

  // Smell 2: Duplicated code blocks (Formatting logic 1)
  formatTodoForDisplay(todo) {
    const rawDate = todo.createdAt ? todo.createdAt : new Date().toISOString();
    const cleanTitle = todo.title ? todo.title.trim().toUpperCase() : "";
    const status = todo.completed ? "DONE" : "PENDING";
    return `[${status}] #${todo.id} - ${cleanTitle} (Created: ${rawDate})`;
  }

  // Smell 2 (cont): Duplicated code blocks (Formatting logic 2 - almost identical to formatTodoForDisplay)
  formatArchivedTodo(todo) {
    const rawDate = todo.createdAt ? todo.createdAt : new Date().toISOString();
    const cleanTitle = todo.title ? todo.title.trim().toUpperCase() : "";
    const status = todo.completed ? "DONE" : "PENDING";
    return `ARCHIVED -> [${status}] #${todo.id} - ${cleanTitle} (Created: ${rawDate})`;
  }

  // Smell 5: Empty catch block
  parseMetadata(jsonString) {
    let parsed = {};
    try {
      parsed = JSON.parse(jsonString);
    } catch (err) {
      // Empty catch block
    }
    return parsed;
  }

  // Smell 6: Dead / unreachable code
  search(query) {
    const results = [];
    for (const todo of this.todos) {
      if (todo.title.includes(query)) {
        results.push(todo);
      }
    }
    return results;
    console.log("This code is unreachable and dead"); // Unreachable code smell
  }

  // Smell 8: Inconsistent return types & useless variable assignment
  isValidTodoCount() {
    let res = null;
    res = this.todos.length;
    if (res > 1000) {
      return false;
    }
    // implicit return of undefined otherwise
  }
}

module.exports = { TodoList };
