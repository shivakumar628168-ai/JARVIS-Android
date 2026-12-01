import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(path.join(dir, "jarvis-tasks.db"));

db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    description TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    result TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_status
  ON tasks(status);

  CREATE INDEX IF NOT EXISTS idx_tasks_created
  ON tasks(created_at);
`);

const ALLOWED_TYPES = new Set([
  "note",
  "draft",
  "todo",
  "calculation"
]);

function cleanText(value, maxLength = 1000) {
  if (typeof value !== "string") {
    throw new Error("Text must be a string.");
  }

  const text = value.trim();

  if (!text || text.length > maxLength) {
    throw new Error(`Text must contain 1–${maxLength} characters.`);
  }

  return text;
}

// Safe arithmetic parser. No eval() or arbitrary code execution.
function calculate(expression) {
  const input = cleanText(expression, 200);

  if (!/^[0-9+\-*/().\s]+$/.test(input)) {
    throw new Error("Only basic arithmetic expressions are allowed.");
  }

  let position = 0;

  function skipSpaces() {
    while (/\s/.test(input[position] || "")) position++;
  }

  function parseNumber() {
    skipSpaces();

    const start = position;
    let dots = 0;

    while (/[0-9.]/.test(input[position] || "")) {
      if (input[position] === ".") dots++;
      position++;
    }

    const token = input.slice(start, position);

    if (!token || dots > 1 || token === ".") {
      throw new Error("Invalid number.");
    }

    const value = Number(token);

    if (!Number.isFinite(value)) {
      throw new Error("Invalid calculation.");
    }

    return value;
  }

  function parseFactor() {
    skipSpaces();

    if (input[position] === "+") {
      position++;
      return parseFactor();
    }

    if (input[position] === "-") {
      position++;
      return -parseFactor();
    }

    if (input[position] === "(") {
      position++;
      const value = parseExpression();
      skipSpaces();

      if (input[position] !== ")") {
        throw new Error("Missing closing parenthesis.");
      }

      position++;
      return value;
    }

    return parseNumber();
  }

  function parseTerm() {
    let value = parseFactor();

    while (true) {
      skipSpaces();
      const operator = input[position];

      if (operator !== "*" && operator !== "/") break;

      position++;
      const right = parseFactor();

      if (operator === "/" && right === 0) {
        throw new Error("Cannot divide by zero.");
      }

      value = operator === "*" ? value * right : value / right;
    }

    return value;
  }

  function parseExpression() {
    let value = parseTerm();

    while (true) {
      skipSpaces();
      const operator = input[position];

      if (operator !== "+" && operator !== "-") break;

      position++;
      const right = parseTerm();

      value = operator === "+" ? value + right : value - right;
    }

    return value;
  }

  const result = parseExpression();
  skipSpaces();

  if (position !== input.length || !Number.isFinite(result)) {
    throw new Error("Invalid arithmetic expression.");
  }

  return Number(result.toPrecision(12));
}

export function createTask({ type, description, payload = {} }) {
  if (!ALLOWED_TYPES.has(type)) {
    throw new Error("Unsupported task type.");
  }

  const safeDescription = cleanText(description, 500);

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Task payload must be an object.");
  }

  const safePayload = {};

  if (type === "note" || type === "draft") {
    safePayload.content = cleanText(payload.content, 2000);
  } else if (type === "todo") {
    safePayload.content = cleanText(payload.content, 500);
  } else if (type === "calculation") {
    safePayload.expression = cleanText(payload.expression, 200);
  }

  const result = db.prepare(`
    INSERT INTO tasks (type, description, payload)
    VALUES (?, ?, ?)
  `).run(type, safeDescription, JSON.stringify(safePayload));

  return getTask(Number(result.lastInsertRowid));
}

export function getTask(id) {
  if (!Number.isSafeInteger(id) || id < 1) return null;

  const row = db.prepare(
    "SELECT * FROM tasks WHERE id = ?"
  ).get(id);

  if (!row) return null;

  return {
    ...row,
    payload: JSON.parse(row.payload)
  };
}

export function listTasks(limit = 50) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));

  return db.prepare(`
    SELECT * FROM tasks
    ORDER BY id DESC
    LIMIT ?
  `).all(safeLimit).map(row => ({
    ...row,
    payload: JSON.parse(row.payload)
  }));
}

export function executeTask(id) {
  const task = getTask(id);

  if (!task) throw new Error("Task not found.");

  if (task.status !== "pending") {
    throw new Error("Only pending tasks can be executed.");
  }

  let result;

  try {
    if (task.type === "calculation") {
      result = String(calculate(task.payload.expression));
    } else if (task.type === "note") {
      result = "Note stored in JARVIS task history.";
    } else if (task.type === "draft") {
      result = "Draft stored in JARVIS task history. Review before sending.";
    } else if (task.type === "todo") {
      result = "To-do ready to be added to JARVIS Task Manager.";
    } else {
      throw new Error("Unsupported task.");
    }

    db.prepare(`
      UPDATE tasks
      SET status = 'completed',
          result = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(result, id);

    return getTask(id);
  } catch (error) {
    db.prepare(`
      UPDATE tasks
      SET status = 'failed',
          result = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(error.message, id);

    throw error;
  }
}

export function closeTaskDatabase() {
  db.close();
}
