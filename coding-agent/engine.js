import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const PROJECTS_DIR = path.join(ROOT, "projects");

const QWEN_URL =
  process.env.JARVIS_QWEN_URL ||
  "http://127.0.0.1:8080/v1/chat/completions";

const QWEN_MODEL = process.env.JARVIS_QWEN_MODEL || "qwen";

export function validateProjectName(name) {
  return (
    typeof name === "string" &&
    /^[a-zA-Z0-9_-]{1,50}$/.test(name)
  );
}

export function validateRelativeFilePath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    return false;
  }

  if (
    filePath.includes("\\") ||
    filePath.includes("\0") ||
    path.posix.isAbsolute(filePath)
  ) {
    return false;
  }

  const normalized = path.posix.normalize(filePath);

  return (
    normalized !== "." &&
    normalized !== ".." &&
    !normalized.startsWith("../") &&
    normalized === filePath
  );
}

export async function askQwen(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new Error("Prompt cannot be empty.");
  }

  const response = await fetch(QWEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      model: QWEN_MODEL,
      messages: [
        {
          role: "system",
          content:
            "You are the JARVIS coding assistant. Provide accurate, secure coding guidance. Never claim to execute code or access files."
        },
        { role: "user", content: prompt }
      ],
      temperature: 0.2,
      max_tokens: 1200,
      stream: false
    })
  });

  if (!response.ok) {
    throw new Error(`Qwen returned HTTP ${response.status}`);
  }

  const data = await response.json();
  const result = data?.choices?.[0]?.message?.content;

  if (typeof result !== "string" || !result.trim()) {
    throw new Error("Qwen returned an empty response.");
  }

  return result.trim();
}

export async function initializeCodingWorkspace() {
  await fs.mkdir(PROJECTS_DIR, {
    recursive: true,
    mode: 0o700
  });

  return PROJECTS_DIR;
}

export async function generateProjectFiles(description) {
  if (
    typeof description !== "string" ||
    description.trim().length < 5 ||
    description.length > 4000
  ) {
    throw new Error("Project description must be 5–4000 characters.");
  }

  const prompt = `
Create a small software project based on this description:

${description}

Return ONLY valid JSON in this exact structure:
{
  "name": "project-name",
  "summary": "Short explanation",
  "files": [
    {
      "path": "relative/file/path",
      "content": "complete file content"
    }
  ]
}

Rules:
- Generate no more than 12 files.
- Each file must be smaller than 20000 characters.
- Use relative file paths only.
- Do not use ../ or absolute paths.
- Do not include node_modules, secrets, credentials or environment files.
- Do not include scripts that download or execute remote code.
- Do not include automatic installation or execution commands.
- Return JSON only.
`;

  const raw = await askQwen(prompt);

  let result;

  try {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    result = JSON.parse(cleaned);
  } catch {
    throw new Error("Qwen returned invalid JSON. Please retry.");
  }

  if (
    !result ||
    !validateProjectName(result.name) ||
    !Array.isArray(result.files) ||
    result.files.length < 1 ||
    result.files.length > 12
  ) {
    throw new Error("Generated project structure is invalid.");
  }

  const seen = new Set();
  let totalCharacters = 0;

  for (const file of result.files) {
    if (
      !file ||
      !validateRelativeFilePath(file.path) ||
      typeof file.content !== "string" ||
      file.content.length > 20000
    ) {
      throw new Error("Generated file failed validation.");
    }

    if (
      /(^|\/)(node_modules|\.git|\.env)(\/|$)/i.test(file.path) ||
      /\.(pem|key|keystore|jks)$/i.test(file.path)
    ) {
      throw new Error("Generated project contains a restricted file.");
    }

    if (seen.has(file.path)) {
      throw new Error("Generated project contains duplicate paths.");
    }

    seen.add(file.path);
    totalCharacters += file.content.length;

    if (totalCharacters > 100000) {
      throw new Error("Generated project is too large.");
    }
  }

  return {
    name: result.name,
    summary: String(result.summary || "").slice(0, 1000),
    files: result.files
  };
}
