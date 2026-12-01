import { DatabaseSync } from "node:sqlite";

const QWEN_URL = process.env.JARVIS_QWEN_URL || "http://127.0.0.1:8080/v1/chat/completions";
const QWEN_MODEL = process.env.JARVIS_QWEN_MODEL || "qwen";

function createBridgeStore(dbPath, existingDb) {
  if (existingDb && typeof existingDb.prepare === "function") {
    return {
      logAction(utterance, intentType, payloadJson) {
        existingDb.prepare(
          "INSERT INTO jarvis_action_log (utterance, intent_type, payload_json) VALUES (?, ?, ?)"
        ).run(utterance, intentType, payloadJson);
      },
      insertMemory(kind, content, tagsStr, importance) {
        existingDb.prepare(
          "INSERT INTO jarvis_memories (kind, content, tags, importance) VALUES (?, ?, ?, ?)"
        ).run(kind, content, tagsStr, importance);
      },
      listMemories(limit = 120) {
        return existingDb.prepare(
          "SELECT id, kind, content, tags, importance, created_at FROM jarvis_memories ORDER BY importance DESC, id DESC LIMIT ?"
        ).all(limit);
      }
    };
  }

  try {
    const sqliteDb = new DatabaseSync(dbPath || "./jarvis.db");
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS jarvis_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT "",
        importance REAL NOT NULL DEFAULT 0.7,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS jarvis_action_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        utterance TEXT NOT NULL,
        intent_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);

    return {
      logAction(utterance, intentType, payloadJson) {
        sqliteDb.prepare(
          "INSERT INTO jarvis_action_log (utterance, intent_type, payload_json) VALUES (?, ?, ?)"
        ).run(utterance, intentType, payloadJson);
      },
      insertMemory(kind, content, tagsStr, importance) {
        sqliteDb.prepare(
          "INSERT INTO jarvis_memories (kind, content, tags, importance) VALUES (?, ?, ?, ?)"
        ).run(kind, content, tagsStr, importance);
      },
      listMemories(limit = 120) {
        return sqliteDb.prepare(
          "SELECT id, kind, content, tags, importance, created_at FROM jarvis_memories ORDER BY importance DESC, id DESC LIMIT ?"
        ).all(limit);
      }
    };
  } catch (error) {
    throw new Error(`Unable to initialize Assistant Bridge SQLite store at ${dbPath}: ${error.message}`, { cause: error });
  }
}

export function attachAssistantBridge(app, dbPath = "./jarvis.db", existingDb = null, legacyMemoryDb = null) {
  const store = createBridgeStore(dbPath, existingDb);

  function rememberFact(content, kind = "semantic", tags = [], importance = 0.8) {
    const cleanContent = String(content).trim();

    store.insertMemory(kind, cleanContent, tags.join(","), importance);

    if (kind === "semantic" && legacyMemoryDb) {
      legacyMemoryDb.prepare(
        "INSERT OR IGNORE INTO memories (fact) VALUES (?)"
      ).run(cleanContent);
    }
  }

  function recallMemories(query, limit = 5) {
    const terms = String(query)
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 2);

    const rows = store.listMemories(120);

    if (legacyMemoryDb) {
      const legacyRows = legacyMemoryDb.prepare(
        "SELECT id, fact, updated_at FROM memories ORDER BY id DESC LIMIT 120"
      ).all().map((row) => ({
        id: "legacy-" + row.id,
        kind: "semantic",
        content: row.fact,
        tags: "",
        importance: 0.8,
        created_at: row.updated_at
      }));

      rows.push(...legacyRows);
    }

    const seen = new Set();
    const uniqueRows = rows.filter((row) => {
      const key = String(row.content || "").trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    if (!terms.length) return uniqueRows.slice(0, limit);

    return uniqueRows
      .map((row) => {
        const hay = (row.content + " " + row.tags).toLowerCase();
        const hits = terms.reduce(
          (acc, word) => acc + (hay.includes(word) ? 1 : 0),
          0
        );
        return { row, score: hits * 2 + Number(row.importance || 0.5) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((item) => item.row);
  }

  function parseLocalCommands(utterance) {
    const steps = utterance
      .split(/\s+(?:and then|then|and)\s+/i)
      .map((s) => s.trim())
      .filter(Boolean);

    const actions = [];
    for (const step of steps) {
      const low = step.toLowerCase();

      const typeIntoMatch = step.match(
        /^type\s+(.+?)\s+(?:into|in)\s+(?:the\s+)?(.+?)\s+field$/i
      );

      if (typeIntoMatch) {
        actions.push({
          type: "TYPE_TEXT",
          text: typeIntoMatch[1].trim(),
          target: typeIntoMatch[2].trim()
        });
      } else if (/^type\s+/i.test(step)) {
        actions.push({
          type: "TYPE_TEXT",
          text: step.replace(/^type\s+/i, "").trim(),
          target: ""
        });
      } else if (low.startsWith("open ")) {
        actions.push({ type: "OPEN_APP", target: step.slice(5).trim() });
      } else if (low.startsWith("search youtube for ")) {
        actions.push({ type: "YOUTUBE_SEARCH", query: step.slice(19).trim() });
      } else if (low.startsWith("search ") || low.startsWith("google ")) {
        actions.push({ type: "WEB_SEARCH", query: step.replace(/^(search|google)\s+/i, "").trim() });
      } else if (low.startsWith("tap ") || low.startsWith("click ")) {
        actions.push({ type: "UI_TAP", target: step.replace(/^(tap|click)\s+/i, "").trim() });
      } else if (low.includes("scroll down")) {
        actions.push({ type: "UI_SCROLL", direction: "down" });
      } else if (low.includes("scroll up")) {
        actions.push({ type: "UI_SCROLL", direction: "up" });
      } else if (low === "go back" || low === "back") {
        actions.push({ type: "UI_GLOBAL", action: "BACK" });
      } else if (low === "go home" || low === "home") {
        actions.push({ type: "UI_GLOBAL", action: "HOME" });
      } else if (low.includes("read notifications")) {
        actions.push({ type: "READ_NOTIFICATIONS" });
      } else if (low.startsWith("reply to ")) {
        const rest = step.slice(9).trim();
        const idx = rest.indexOf(" ");
        if (idx > 0) {
          actions.push({
            type: "REPLY_NOTIFICATION",
            sender: rest.slice(0, idx).trim(),
            message: rest.slice(idx + 1).trim()
          });
        }
      } else if (low.includes("volume up")) {
        actions.push({ type: "VOLUME", direction: "up" });
      } else if (low.includes("volume down")) {
        actions.push({ type: "VOLUME", direction: "down" });
      } else if (low.includes("mute")) {
        actions.push({ type: "VOLUME", direction: "mute" });
      } else if (low.includes("wifi") || low.includes("wi-fi")) {
        actions.push({ type: "SETTINGS_PANEL", panel: "wifi" });
      } else if (low.includes("bluetooth")) {
        actions.push({ type: "SETTINGS_PANEL", panel: "bluetooth" });
      } else if (low.includes("pause music") || low.includes("play music")) {
        actions.push({ type: "MEDIA", action: "play_pause" });
      } else if (low.includes("next song") || low.includes("next track")) {
        actions.push({ type: "MEDIA", action: "next" });
      } else if (low.startsWith("call ")) {
        actions.push({ type: "CALL_DIAL", target: step.slice(5).trim() });
      } else if (low.includes("set timer")) {
        const minMatch = low.match(/(\d+)\s*(?:min|minute|minutes)/);
        const secMatch = low.match(/(\d+)\s*(?:sec|second|seconds)/);
        const mins = minMatch ? parseInt(minMatch[1], 10) : 0;
        const secs = secMatch ? parseInt(secMatch[1], 10) : 0;
        const totalSec = (mins * 60) + secs > 0 ? (mins * 60) + secs : 60;
        actions.push({ type: "SET_TIMER", seconds: totalSec, label: "JARVIS" });
      } else if (low.includes("previous song") || low.includes("previous track")) {
        actions.push({ type: "MEDIA", action: "previous" });
      } else if (low.includes("brighter") || low.includes("brightness up")) {
        actions.push({ type: "BRIGHTNESS", direction: "up" });
      } else if (low.includes("dimmer") || low.includes("brightness down")) {
        actions.push({ type: "BRIGHTNESS", direction: "down" });
      } else if (low.startsWith("text ") || low.startsWith("sms ")) {
        const rest = step.replace(/^(text|sms)\s+/i, "").trim();
        const idx = rest.indexOf(" ");
        if (idx > 0) {
          actions.push({
            type: "COMPOSE_SMS",
            target: rest.slice(0, idx).trim(),
            message: rest.slice(idx + 1).trim()
          });
        }
      } else if (low.includes("flashlight on") || low.includes("turn on flashlight") || low.includes("torch on")) {
        actions.push({ type: "TORCH", enabled: true });
      } else if (low.includes("flashlight off") || low.includes("turn off flashlight") || low.includes("torch off")) {
        actions.push({ type: "TORCH", enabled: false });
      } else if (low.includes("take a photo") || low.includes("take picture") || low.includes("open camera")) {
        actions.push({ type: "TAKE_PHOTO" });
      } else if (low.includes("silent mode") || low.includes("ringer silent")) {
        actions.push({ type: "RINGER_MODE", mode: "silent" });
      } else if (low.includes("vibrate mode") || low.includes("ringer vibrate")) {
        actions.push({ type: "RINGER_MODE", mode: "vibrate" });
      } else if (low.includes("ring mode") || low.includes("ringer normal")) {
        actions.push({ type: "RINGER_MODE", mode: "normal" });
      } else if (low.includes("set alarm")) {
        const timeMatch = low.match(
          /\b(?:at|for)\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\b|\b(\d{1,2}):([0-5]\d)\s*(am|pm)?\b|\b(\d{1,2})\s*(am|pm)\b/
        );

        if (timeMatch) {
          let hour = Number(timeMatch[1] ?? timeMatch[4] ?? timeMatch[7]);
          const minute = Number(timeMatch[2] ?? timeMatch[5] ?? 0);
          const period = timeMatch[3] ?? timeMatch[6] ?? timeMatch[8];

          if (period && hour >= 1 && hour <= 12) {
            if (period === "am") hour = hour === 12 ? 0 : hour;
            if (period === "pm") hour = hour === 12 ? 12 : hour + 12;
            actions.push({ type: "SET_ALARM", hour, minute });
          } else if (!period && hour >= 0 && hour <= 23) {
            actions.push({ type: "SET_ALARM", hour, minute });
          }
        }
      } else if (low === "show hud" || low === "open hud") {
        actions.push({ type: "HUD", state: "open" });
      } else if (low === "hide hud" || low === "close hud") {
        actions.push({ type: "HUD", state: "close" });
      }
    }
    return actions;
  }

  app.post("/api/assistant/brain", async (req, res) => {
    try {
      const utterance = String(req.body?.utterance || "").trim();
      const screenContext = String(req.body?.screenContext || "").trim();
      if (!utterance) {
        return res.status(400).json({ success: false, error: "utterance is required." });
      }

      const lower = utterance.toLowerCase();

      if (lower.startsWith("remember that ") || lower.startsWith("remember ")) {
        const fact = utterance.replace(/^remember(\s+that)?\s+/i, "").trim();
        rememberFact(fact, "semantic", fact.split(/\s+/).slice(0, 5), 0.9);
        const payload = {
          mode: "memory_store",
          spokenResponse: "Got it, I will remember that " + fact + ".",
          actions: []
        };
        store.logAction(utterance, "memory_store", JSON.stringify(payload));
        return res.json({ success: true, ...payload });
      }

      const localActions = parseLocalCommands(utterance);

      // Ask for the missing time instead of sending an incomplete alarm request to Qwen.
      if (
        /\\bset alarm\\b/i.test(utterance) &&
        !localActions.some(action => action.type === "SET_ALARM")
      ) {
        const payload = {
          mode: "clarification",
          spokenResponse: "What time should I set the alarm for?",
          actions: []
        };
        store.logAction(utterance, "clarification", JSON.stringify(payload));
        return res.json({ success: true, ...payload });
      }

      if (localActions.length > 0) {
        rememberFact("Ran command: " + utterance, "episodic", ["command"], 0.5);
        const payload = {
          mode: "device_action",
          spokenResponse: localActions.some(action => action.type === "TYPE_TEXT")
            ? "I'll enter that text now."
            : "",
          actions: localActions
        };
        store.logAction(utterance, "device_action", JSON.stringify(payload));
        return res.json({ success: true, ...payload });
      }

      const memories = recallMemories(utterance, 5);
      const memoryBlock = memories.length
        ? memories.map((m) => "- [" + m.kind + "] " + m.content).join("\n")
        : "- None";

      const systemPrompt =
        "You are JARVIS, a fast, practical personal AI assistant. " +
        "Use the stored memories and screen context when relevant. " +
        "Keep spoken answers concise and clear. Respond in the user's language.";

      const userPrompt = [
        "Stored Memories:\n" + memoryBlock,
        screenContext ? "Active Screen Text:\n" + screenContext.slice(0, 400) : "",
        "User Request: " + utterance
      ].filter(Boolean).join("\n\n");

      const qwenRes = await fetch(QWEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          model: QWEN_MODEL,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt }
          ],
          temperature: 0.3,
          max_tokens: 300,
          stream: false
        })
      });

      const qwenJson = qwenRes.ok ? await qwenRes.json() : null;
      const answer = qwenJson?.choices?.[0]?.message?.content?.trim()
        || "I could not reach the local model right now.";

      rememberFact("Asked: " + utterance + " -> " + answer.slice(0, 140), "episodic", ["qa"], 0.6);

      const payload = {
        mode: "hybrid_qwen",
        spokenResponse: answer,
        actions: []
      };
      store.logAction(utterance, "hybrid_qwen", JSON.stringify(payload));

      return res.json({ success: true, ...payload });
    } catch (err) {
      console.error("ASSISTANT_BRAIN_ERROR:", err.stack || err);
        return res.status(500).json({ success: false, error: err.message });
    }
  });
}
