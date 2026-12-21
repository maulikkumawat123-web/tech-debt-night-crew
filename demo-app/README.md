# Demo App - Todo List Library

A simple Node.js todo list library created for the Night Shift hackathon ("Tech debt night crew").

## Getting Started

1. Install dependencies (none required for runtime or tests).
2. Run tests:
   ```bash
   npm test
   ```

## Intentional Code Smells (SonarQube Demo)

This library intentionally incorporates 8 small code smells for demonstration and technical debt tracking:
1. **Unused Local Variable**: `DEFAULT_LOCALE` declared in `src/todo.js` but never used.
2. **Duplicated Code**: Identical formatting logic in `formatTodoForDisplay()` and `formatArchivedTodo()`.
3. **High Cognitive Complexity**: Deeply nested `if/else` statements in `evaluatePriority()`.
4. **Redundant Boolean Literals**: Comparing `completed === true` explicitly in `complete()`.
5. **Empty Catch Block**: Swallowing errors silently in `parseMetadata()`.
6. **Dead / Unreachable Code**: Statement after `return` in `search()`.
7. **Direct Parameter Re-assignment**: Re-assigning `title` parameter in `add()`.
8. **Inconsistent Return Types / Useless Assignment**: `res` variable assignment and mixed return types in `isValidTodoCount()`.
