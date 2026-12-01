const $ = (id) => document.getElementById(id);

const messages = $("messages");
const statusEl = $("status");
const batteryEl = $("battery");
const activity = $("activity");
const mic = $("mic");
const language = $("language");
const promptInput = $("prompt");

let recognition = null;
let busy = false;

language.value = localStorage.getItem("jarvisLanguage") || "en-IN";

language.addEventListener("change", () => {
  localStorage.setItem("jarvisLanguage", language.value);

  if (recognition) {
    try {
      recognition.lang = language.value;
    } catch (error) {
      console.warn("Language update:", error);
    }
  }
});

function setStatus(text, online = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("online", online);
  statusEl.classList.toggle("offline", !online);
}

async function updateBattery() {
  try {
    const response = await fetch("/api/battery");
    if (!response.ok) throw new Error("Battery unavailable");

    const data = await response.json();
    const level = Number(data.percentage ?? data.level);

    if (!Number.isFinite(level)) throw new Error("Invalid battery level");

    const charging = String(data.status || "").toLowerCase() === "charging";
    batteryEl.textContent = (charging ? "⚡" : "🔋") + " " + Math.round(level) + "%";
    batteryEl.title = charging ? "Battery charging" : "Battery status";
    batteryEl.classList.toggle("charging", charging);
  } catch {
    batteryEl.textContent = "🔋 --%";
    batteryEl.title = "Battery status unavailable";
  }
}

updateBattery();
setInterval(updateBattery, 60000);
function setActivity(text, state = "") {
  activity.textContent = text;
  document.body.classList.remove("listening", "thinking");
  if (state) document.body.classList.add(state);
}
let lastUserMessage = "";

const CHAT_STORAGE_KEY = "jarvis-chats";
let currentConversation = [];
let currentConversationId = null;
let pendingWhatsAppDraft = null;

let isRestoringConversation = false;

function saveCurrentConversation() {
  if (!currentConversation.length || isRestoringConversation) return;

  try {
    const chats = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) || "[]");
    const firstUser = currentConversation.find(message => message.who === "user");

    const chat = {
      id: currentConversationId || Date.now(),
      title: firstUser ? firstUser.text.slice(0, 45) : "New conversation",
      updatedAt: new Date().toISOString(),
      messages: currentConversation
    };

    const existingIndex = chats.findIndex(item => item.id === chat.id);
    if (existingIndex >= 0) chats[existingIndex] = chat;
    else chats.unshift(chat);

    currentConversationId = chat.id;
    chats.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(chats.slice(0, 30)));
  } catch (error) {
    console.error("Could not save JARVIS conversation:", error);
  }
}

function addJarvisEmoji(text) {
  const value = String(text ?? "").trim();
  if (!value) return value;

  // Keep existing emojis; only add one when the reply has none.
  if (/\p{Extended_Pictographic}/u.test(value)) return value;

  if (/\b(hello|hi|hey|good morning|good evening)\b/i.test(value))
    return value + " 👋";

  if (/\b(thank you|thanks|welcome)\b/i.test(value))
    return value + " 😊";

  if (/\b(sorry|apologize)\b/i.test(value))
    return value + " 🙏";

  if (/\b(joke|funny|laugh|comedy)\b/i.test(value))
    return value + " 😂";

  if (/\b(complete|success|done|successfully)\b/i.test(value))
    return value + " ✅";

  return value + " 😊";
}


function renderRichMessage(container, rawText) {
  const source = String(rawText ?? "");

  if (
    !window.marked ||
    !window.DOMPurify ||
    typeof window.marked.parse !== "function"
  ) {
    container.textContent = source;
    return;
  }

  const mathParts = [];
  const mathSource = source.replace(
    /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^\n$]+)\$/g,
    function (match, blockDollar, blockBracket, inlineParen, inlineDollar) {
      const display = blockDollar !== undefined || blockBracket !== undefined;
      const formula =
        blockDollar ?? blockBracket ?? inlineParen ?? inlineDollar ?? "";

      const index = mathParts.length;
      mathParts.push({ formula, display });

      const token = "JARVISMATHTOKEN" + index + "END";
      return (display ? "\n\n" : "") + token + (display ? "\n\n" : "");
    }
  );

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (char) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[char];
    });
  }

  const renderer = new window.marked.Renderer();

  renderer.code = function (token) {
    const code = typeof token === "string" ? token : token.text;
    const language = typeof token === "object" ? token.lang : "";
    const lang = String(language || "").trim().toLowerCase();

    if (lang === "chart") {
      return '<div class="jarvis-chart-placeholder" data-chart="' +
        encodeURIComponent(code) + '"></div>\n';
    }

    const safeLang = /^[a-z0-9_+-]+$/i.test(lang) ? lang : "plaintext";
    return '<pre><code class="language-' + safeLang + '">' +
      escapeHtml(code) + '</code></pre>\n';
  };

  let parsed;
  try {
    parsed = window.marked.parse(mathSource, {
      gfm: true,
      breaks: false,
      renderer
    });
  } catch (error) {
    console.warn("JARVIS Markdown rendering:", error);
    container.textContent = source;
    return;
  }

  container.innerHTML = window.DOMPurify.sanitize(parsed, {
    ADD_ATTR: ["data-chart"]
  });

  if (window.hljs) {
    container.querySelectorAll("pre code").forEach(function (block) {
      try {
        window.hljs.highlightElement(block);
      } catch (error) {
        console.warn("JARVIS code highlighting:", error);
      }
    });
  }

  if (window.katex && mathParts.length) {
    const walker = document.createTreeWalker(
      container,
      NodeFilter.SHOW_TEXT
    );
    const textNodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement &&
          !node.parentElement.closest("code, pre, script, style")) {
        textNodes.push(node);
      }
    }

    const tokenPattern = /JARVISMATHTOKEN(\d+)END/g;

    textNodes.forEach(function (node) {
      const value = node.nodeValue;
      tokenPattern.lastIndex = 0;
      if (!tokenPattern.test(value)) return;
      tokenPattern.lastIndex = 0;

      const fragment = document.createDocumentFragment();
      let last = 0;
      let match;

      while ((match = tokenPattern.exec(value)) !== null) {
        fragment.appendChild(
          document.createTextNode(value.slice(last, match.index))
        );

        const part = mathParts[Number(match[1])];
        const math = document.createElement("span");
        math.className = part.display
          ? "jarvis-math jarvis-math-display"
          : "jarvis-math";

        try {
          const output = window.katex.renderToString(part.formula, {
            displayMode: part.display,
            throwOnError: false,
            output: "html"
          });
          math.innerHTML = window.DOMPurify.sanitize(output);
        } catch (error) {
          math.textContent = part.formula;
        }

        fragment.appendChild(math);
        last = match.index + match[0].length;
      }

      fragment.appendChild(
        document.createTextNode(value.slice(last))
      );
      node.parentNode.replaceChild(fragment, node);
    });
  }

  if (window.Chart) {
    container.querySelectorAll(".jarvis-chart-placeholder").forEach(function (placeholder) {
      try {
        const config = JSON.parse(
          decodeURIComponent(placeholder.getAttribute("data-chart") || "")
        );

        const allowedTypes = [
          "bar", "line", "pie", "doughnut", "radar", "polarArea"
        ];
        if (!allowedTypes.includes(config.type)) {
          throw new Error("Unsupported chart type");
        }

        const labels = Array.isArray(config.labels)
          ? config.labels.slice(0, 40).map(String)
          : [];

        let datasets = Array.isArray(config.datasets)
          ? config.datasets.slice(0, 8)
          : [];

        if (!datasets.length && Array.isArray(config.data)) {
          datasets = [{ label: config.label || "Values", data: config.data }];
        }

        datasets = datasets.map(function (dataset, index) {
          const values = Array.isArray(dataset.data)
            ? dataset.data.slice(0, 40).map(Number)
            : [];

          return {
            label: String(dataset.label || "Series " + (index + 1)),
            data: values.map(function (value) {
              return Number.isFinite(value) ? value : 0;
            }),
            borderWidth: 2,
            tension: 0.3
          };
        });

        if (!labels.length || !datasets.length) {
          throw new Error("Chart needs labels and datasets");
        }

        const wrapper = document.createElement("div");
        wrapper.className = "jarvis-chart-wrap";

        const canvas = document.createElement("canvas");
        canvas.setAttribute("aria-label", "JARVIS generated chart");
        canvas.setAttribute("role", "img");
        wrapper.appendChild(canvas);
        placeholder.replaceWith(wrapper);

        new window.Chart(canvas, {
          type: config.type,
          data: { labels, datasets },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
              legend: { display: datasets.length > 1 || ["pie", "doughnut", "polarArea"].includes(config.type) }
            },
            scales: ["pie", "doughnut", "polarArea"].includes(config.type)
              ? {}
              : { y: { beginAtZero: true } }
          }
        });
      } catch (error) {
        const message = document.createElement("p");
        message.className = "jarvis-chart-error";
        message.textContent = "Chart could not be displayed: " + error.message;
        placeholder.replaceWith(message);
      }
    });
  }
}

function addMessage(text, who, imageUrl = null, sources = []) {
  if (!isRestoringConversation && (who === "user" || who === "jarvis")) {
    currentConversation.push({ text: String(text), who, imageUrl: imageUrl || null, sources: Array.isArray(sources) ? sources : [] });
    saveCurrentConversation();
  }

  const div = document.createElement("div");
  div.className = `bubble ${who}`;
  renderRichMessage(div, text);

  if (
    typeof imageUrl === "string" &&
    /^\/generated\/[a-f0-9-]+\.png$/i.test(imageUrl)
  ) {
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = "Image generated by JARVIS";
    image.className = "generated-chat-image";
    image.loading = "lazy";
    div.appendChild(image);
  }

  // JARVIS MESSAGE SOURCES
  if (Array.isArray(sources) && sources.length) {
    const sourceBox = document.createElement("div");
    sourceBox.className = "message-sources";

    const heading = document.createElement("div");
    heading.className = "message-sources-title";
    heading.textContent = "Sources";
    sourceBox.appendChild(heading);

    sources.slice(0, 5).forEach(source => {
      if (!source || typeof source.url !== "string") return;

      try {
        const safeUrl = new URL(source.url);
        if (!["http:", "https:"].includes(safeUrl.protocol)) return;

        const link = document.createElement("a");
        link.href = safeUrl.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent =
          typeof source.title === "string" && source.title.trim()
            ? source.title.trim().slice(0, 120)
            : safeUrl.hostname;

        sourceBox.appendChild(link);
      } catch {}
    });

    if (sourceBox.querySelector("a")) {
      div.appendChild(sourceBox);
    }
  }

  messages.appendChild(div);

  if (who === "jarvis") {
    const actions = document.createElement("div");
    actions.className = "message-actions";

    const icons = {
      copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>',
      like: '<svg viewBox="0 0 24 24"><path d="M7 10v11H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3Zm0 0 5-8c2 0 3 2 2 4l-1 4h6a2 2 0 0 1 2 2l-2 7a2 2 0 0 1-2 2H7"/></svg>',
      dislike: '<svg viewBox="0 0 24 24"><path d="M7 14V3H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3Zm0 0 5 8c2 0 3-2 2-4l-1-4h6a2 2 0 0 0 2-2l-2-7a2 2 0 0 0-2-2H7"/></svg>',
      read: '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4V5Zm4 4a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12"/></svg>',
      regenerate: '<svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.5-3"/></svg>',
      share: '<svg viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.7 10.7 6.6-4.4m-6.6 7 6.6 4.4"/></svg>'
    };

    const makeButton = (label, icon, action) => {
      const button = document.createElement("button");
      button.type = "button";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = icon + `<span>${label}</span>`;
      button.addEventListener("click", action);
      actions.appendChild(button);
      return button;
    };

    const copyButton = makeButton("Copy", icons.copy, async () => {
      try {
        await navigator.clipboard.writeText(String(text));
      } catch {
        const area = document.createElement("textarea");
        area.value = String(text);
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      copyButton.querySelector("span").textContent = "Copied";
    });

    let selected = null;
    const toggleFeedback = button => {
      if (selected === button) {
        selected = null;
        button.classList.remove("active");
      } else {
        selected?.classList.remove("active");
        selected = button;
        button.classList.add("active");
      }
    };

    const like = makeButton("Like", icons.like, () => toggleFeedback(like));
    const dislike = makeButton("Dislike", icons.dislike, () => toggleFeedback(dislike));

    makeButton("Read Aloud", icons.read, () => speak(text));
    makeButton("Regenerate", icons.regenerate, () => {
      if (lastUserMessage && !busy) sendMessage(lastUserMessage, true);
    });
    makeButton("Share", icons.share, async () => {
      if (navigator.share) {
        try {
          await navigator.share({ title: "JARVIS response", text: String(text) });
        } catch (error) {
          if (error.name !== "AbortError") console.log(error);
        }
      } else {
        try {
          await navigator.clipboard.writeText(String(text));
        } catch (error) {
          console.log(error);
        }
      }
    });

    messages.appendChild(actions);
  }

  messages.scrollTop = messages.scrollHeight;
}
let fishAudioPlayer = null;
let fishAudioPending = false;
let jarvisMuted = localStorage.getItem("jarvisMuted") === "true";

function cleanSpeechText(text) {
  return String(text ?? "")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\uFE0F/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

async function speak(text, onDone) {
  text = cleanSpeechText(text);
  if (jarvisMuted) { if (onDone) onDone(); return; }
  if (!text) {
    if (onDone) onDone();
    return;
  }
  fishAudioPending = true;
  if (fishAudioPlayer) {
    fishAudioPlayer.pause();
    fishAudioPlayer = null;
  }
  window.speechSynthesis?.cancel();

  const finished = () => {
    fishAudioPending = false;
    $("mic").classList.remove("speaking");
    document.getElementById("energyParticles")?.classList.remove("jarvis-speaking");
    if (onDone) onDone();
  };

  try {
    const response = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    });

    if (!response.ok) throw new Error("Fish Audio unavailable");

    const audioBlob = await response.blob();
    if (jarvisMuted) { fishAudioPending = false; if (onDone) onDone(); return; }
    const audioUrl = URL.createObjectURL(audioBlob);
    fishAudioPlayer = new Audio(audioUrl);
    fishAudioPlayer.volume = getJarvisVoiceVolume();

    fishAudioPlayer.onplay = () => {
      setActivity("JARVIS IS SPEAKING");
      $("mic").classList.add("speaking");
      document.getElementById("energyParticles")?.classList.add("jarvis-speaking");
    };

    fishAudioPlayer.onended = () => {
      URL.revokeObjectURL(audioUrl);
      fishAudioPlayer = null;
      finished();
    };

    fishAudioPlayer.onerror = () => {
      URL.revokeObjectURL(audioUrl);
      fishAudioPlayer = null;
      fallbackSpeak(text, onDone);
    };

    await fishAudioPlayer.play();
    return;
  } catch (error) {
    fallbackSpeak(text, onDone);
  }
}

function fallbackSpeak(text, onDone) {
  if (jarvisMuted) { fishAudioPending = false; if (onDone) onDone(); return; }
  if (!("speechSynthesis" in window)) {
    fishAudioPending = false;
    if (onDone) onDone();
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = language.value;
  utterance.rate = getJarvisSpeechRate();
  utterance.volume = getJarvisVoiceVolume();

  const voices = window.speechSynthesis.getVoices();
  const prefix = language.value.split("-")[0].toLowerCase();
  const match = voices.find(v => v.lang.toLowerCase().startsWith(prefix));
  if (match) utterance.voice = match;

  utterance.onstart = () => {
    setActivity("JARVIS IS SPEAKING");
    $("mic").classList.add("speaking");
    document.getElementById("energyParticles")?.classList.add("jarvis-speaking");
  };

  utterance.onend = () => {
    fishAudioPending = false;
    $("mic").classList.remove("speaking");
    document.getElementById("energyParticles")?.classList.remove("jarvis-speaking");
    if (onDone) onDone();
  };

  utterance.onerror = () => {
    fishAudioPending = false;
    $("mic").classList.remove("speaking");
    document.getElementById("energyParticles")?.classList.remove("jarvis-speaking");
    if (onDone) onDone();
  };

  window.speechSynthesis.speak(utterance);
}


function handleWhatsAppChatInput(clean) {
  const text = clean.trim();

  const reply = (message) => {
    addMessage(message, "jarvis");
    speak(message, resumeWakeListening);
  };

  if (!pendingWhatsAppDraft) {
    const match = text.match(
      /^(?:please\s+)?(?:send\s+(?:a\s+)?(?:whatsapp\s+)?message\s+to|whatsapp\s+message\s+to|message)\s+(.+?)\s*$/i
    );

    if (!match) return false;

    pendingWhatsAppDraft = {
      stage: "phone",
      recipient: match[1].trim()
    };

    addMessage(text, "user");
    lastUserMessage = text;
    promptInput.value = "";

    reply("What is " + pendingWhatsAppDraft.recipient +
      "'s WhatsApp phone number, including the country code?");
    return true;
  }

  addMessage(text, "user");
  lastUserMessage = text;
  promptInput.value = "";

  if (/^(cancel|stop|never mind)$/i.test(text)) {
    pendingWhatsAppDraft = null;
    reply("WhatsApp message preparation cancelled.");
    return true;
  }

  if (pendingWhatsAppDraft.stage === "phone") {
    const phone = text.replace(/[^0-9]/g, "");

    if (phone.length < 7 || phone.length > 15) {
      reply("That number doesn't look valid. Please enter the full number with country code.");
      return true;
    }

    pendingWhatsAppDraft.phone = phone;
    pendingWhatsAppDraft.stage = "message";

    reply("What message should I prepare for " +
      pendingWhatsAppDraft.recipient + "?");
    return true;
  }

  if (pendingWhatsAppDraft.stage === "message") {
    if (!text || text.length > 2000) {
      reply("Please enter a message between 1 and 2000 characters.");
      return true;
    }

    pendingWhatsAppDraft.message = text;
    pendingWhatsAppDraft.stage = "confirm";

    reply(
      "Here is your WhatsApp draft for " +
      pendingWhatsAppDraft.recipient +
      ":\n\n" + text +
      "\n\nType CONFIRM to open WhatsApp with this draft, or CANCEL to stop."
    );
    return true;
  }

  if (pendingWhatsAppDraft.stage === "confirm") {
    if (!/^confirm$/i.test(text)) {
      reply("Please type CONFIRM to open WhatsApp, or CANCEL to stop.");
      return true;
    }

    let opened = false;

    try {
      opened =
        window.AndroidApps?.openWhatsAppDraft?.(
          pendingWhatsAppDraft.phone,
          pendingWhatsAppDraft.message
        ) === true;
    } catch (error) {
      console.error("WhatsApp draft error:", error);
    }

    if (opened) {
      pendingWhatsAppDraft = null;
      playJarvisTechSound("launch");
      reply("Opening WhatsApp with your prepared message. Please review it and tap Send yourself.");
    } else {
      reply("I couldn't open WhatsApp. Please check that the updated JARVIS app and WhatsApp are installed.");
    }

    return true;
  }

  return false;
}

async function sendMessage(text, regenerate = false) {
  const clean = text.trim();
  if (!clean || busy) return;
  if (!regenerate && handleWhatsAppChatInput(clean)) return;
  if (!regenerate) lastUserMessage = clean;
  if (!regenerate) addMessage(clean, "user");
  promptInput.value = "";
  busy = true;
  $("send").disabled = true;
  setActivity("PROCESSING YOUR REQUEST", "thinking");

  const thinkingIndicator = document.createElement("div");
  thinkingIndicator.className = "bubble jarvis thinking-indicator";
  thinkingIndicator.setAttribute("role", "status");
  thinkingIndicator.setAttribute("aria-label", "JARVIS is thinking");
  thinkingIndicator.innerHTML = "<span></span><span></span><span></span>";
  messages.appendChild(thinkingIndicator);
  messages.scrollTop = messages.scrollHeight;

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: window.jarvisAssistInstruction
          ? window.jarvisAssistInstruction + "\\n\\nUser request: " + clean
          : clean,
        language: language.value
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Request failed");

    if (data.action?.type === "open_app") {
      let opened = false;

      try {
        opened = window.AndroidApps?.openApp?.(data.action.name) === true;
      } catch (error) {
        opened = false;
      }

      if (opened) playJarvisTechSound("launch");

      data.reply = opened
        ? "Opening " + data.action.name + "."
        : "I couldn't find an installed app named " + data.action.name + ".";
    } else if (data.action?.type === "set_alarm") {
      let opened = false;

      try {
        opened = window.AndroidApps?.setAlarm?.(
          Number(data.action.hour),
          Number(data.action.minute),
          String(data.action.label || "JARVIS Alarm")
        ) === true;
      } catch (error) {
        console.error("JARVIS alarm launch failed:", error);
        opened = false;
      }

      if (opened) {
        playJarvisTechSound("launch");
        const hour = Number(data.action.hour);
        const minute = Number(data.action.minute);
        const displayHour = hour % 12 || 12;
        const period = hour < 12 ? "AM" : "PM";
        const displayMinute = String(minute).padStart(2, "0");

        data.reply = "I've opened Clock with " + displayHour + ":" +
          displayMinute + " " + period +
          ". Review the alarm and tap Save. It is not saved until you do that.";
      } else {
        data.reply = "I couldn't open the Clock app. No alarm was saved.";
      }
    }
    thinkingIndicator.remove();
    data.reply = addJarvisEmoji(data.reply);
    addMessage(data.reply, "jarvis", data.imageUrl, data.sources);
    speak(data.reply, resumeWakeListening);
  } catch (err) {
    thinkingIndicator.remove();
    addMessage(err.message || "I couldn't connect. Please try again.", "jarvis");
    setActivity("CONNECTION ISSUE");
  } finally {
    thinkingIndicator.remove();
    busy = false;
    $("send").disabled = false;
    if (!window.speechSynthesis?.speaking) setActivity("READY WHEN YOU ARE");
  }
}
$("form").addEventListener("submit", e => {
  e.preventDefault();
  sendMessage(promptInput.value);
});
$("clear").addEventListener("click", () => {
  currentConversation = [];
  currentConversationId = null;
  pendingWhatsAppDraft = null;
  messages.replaceChildren();

  isRestoringConversation = true;
  addMessage("Conversation cleared. What would you like to do?", "jarvis");
  isRestoringConversation = false;

  window.speechSynthesis?.cancel();
});
async function checkServer() {
  try {
    const r = await fetch("/api/health", { cache: "no-store" });
    if (!r.ok) throw new Error("Health check failed");

    const d = await r.json();
    setStatus(
      d.qwenConnected ? "AI CONNECTED" : "AI OFFLINE",
      d.qwenConnected
    );
  } catch {
    setStatus("AI OFFLINE", false);
  }
}
checkServer();
setInterval(checkServer, 5000);

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

let voiceSessionActive = false;
let wakeMode = true;
let commandMode = false;

let particleAudioStream = null;
let particleAudioContext = null;
let particleAudioFrame = 0;

async function startParticleAudioMeter() {
  if (particleAudioStream || !navigator.mediaDevices?.getUserMedia) return;

  try {
    particleAudioStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Audio analyser unavailable');

    particleAudioContext = new AudioContextClass();
    await particleAudioContext.resume();

    const source = particleAudioContext.createMediaStreamSource(particleAudioStream);
    const analyser = particleAudioContext.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    const samples = new Uint8Array(analyser.fftSize);
    let smoothLevel = 0;

    const measure = () => {
      if (!particleAudioStream || !particleAudioContext) return;

      analyser.getByteTimeDomainData(samples);
      let sum = 0;

      for (const sample of samples) {
        const value = (sample - 128) / 128;
        sum += value * value;
      }

      const rms = Math.sqrt(sum / samples.length);
      const target = Math.max(0, Math.min(1, (rms - 0.012) * 12));
      smoothLevel += (target - smoothLevel) * (target > smoothLevel ? 0.28 : 0.09);
      window.jarvisVoiceLevel = smoothLevel;

      particleAudioFrame = requestAnimationFrame(measure);
    };

    measure();
  } catch (error) {
    window.jarvisVoiceLevel = 0;
    if (particleAudioStream) {
      particleAudioStream.getTracks().forEach(track => track.stop());
    }
    particleAudioStream = null;
    if (particleAudioContext) {
      particleAudioContext.close().catch(() => {});
      particleAudioContext = null;
    }
  }
}

function stopParticleAudioMeter() {
  cancelAnimationFrame(particleAudioFrame);
  particleAudioFrame = 0;
  window.jarvisVoiceLevel = 0;

  if (particleAudioStream) {
    particleAudioStream.getTracks().forEach(track => track.stop());
    particleAudioStream = null;
  }

  if (particleAudioContext) {
    particleAudioContext.close().catch(() => {});
    particleAudioContext = null;
  }
}

let recognitionStartTimer = null;
let recognitionRunning = false;
let recognitionStarting = false;
let voiceRestartPending = false;
let backgroundVoiceActive = false;
let backgroundVoicePausedForTap = false;
let foregroundVoiceWasActive = false;

function isJarvisSpeaking() {
  return fishAudioPending ||
    !!fishAudioPlayer ||
    !!window.speechSynthesis?.speaking;
}
// JARVIS 3.5 — Gesture Control screen switches
const gestureMasterToggle = $("gestureMasterToggle");
const gestureVoiceToggle = $("gestureVoiceToggle");
const gestureHandToggle = $("gestureHandToggle");
const gestureScreenStatus = $("gestureScreenStatus");
const gestureCameraStatus = $("gestureCameraStatus");
const gestureStop = $("gestureStop");

function updateGestureScreen() {
  const master = gestureMasterToggle?.checked || false;
  const voice = master && gestureVoiceToggle?.checked;
  const hand = master && gestureHandToggle?.checked;

  if (gestureScreenStatus) {
    gestureScreenStatus.textContent = !master
      ? "SYSTEM STANDBY"
      : voice && hand
        ? "VOICE READY • HAND SETUP REQUIRED"
        : voice
          ? "VOICE MODE SELECTED"
          : hand
            ? "HAND SETUP REQUIRED"
            : "SYSTEM READY";
  }

  if (gestureCameraStatus) {
    gestureCameraStatus.textContent = "CAMERA OFF";
  }
}

gestureMasterToggle?.addEventListener("change", updateGestureScreen);
gestureVoiceToggle?.addEventListener("change", updateGestureScreen);
gestureHandToggle?.addEventListener("change", updateGestureScreen);

gestureStop?.addEventListener("click", () => {
  if (gestureMasterToggle) gestureMasterToggle.checked = false;
  if (gestureVoiceToggle) gestureVoiceToggle.checked = false;
  if (gestureHandToggle) gestureHandToggle.checked = false;
  updateGestureScreen();
});

updateGestureScreen();
function startRecognition() {
  if (!recognition || !voiceSessionActive || (backgroundVoiceActive && !backgroundVoicePausedForTap) || busy || isJarvisSpeaking()) return;
  if (recognitionRunning || recognitionStarting || recognitionStartTimer) return;

  recognitionStartTimer = setTimeout(() => {
    recognitionStartTimer = null;

    if (!voiceSessionActive || backgroundVoiceActive || busy || isJarvisSpeaking()) return;
    if (recognitionRunning || recognitionStarting) return;

    try {
      recognition.lang = language.value;
      recognitionStarting = true;
      recognition.start();
    } catch {
      recognitionStarting = false;
      setActivity("WAITING TO RESTART LISTENING");
    }
  }, 500);
}

function resumeWakeListening() {
  if (!voiceSessionActive || backgroundVoiceActive) return;

  wakeMode = true;
  commandMode = false;
  voiceRestartPending = true;

  if (!recognitionRunning && !recognitionStarting) {
    voiceRestartPending = false;
    startRecognition();
  }
}


function handleJarvisVoiceUiCommand(rawCommand) {
  const command = rawCommand
    .toLowerCase()
    .replace(/[.!?,]/g, "")
    .trim();

  if (/^(stop listening|stop voice|turn off voice|disable voice)( please)?$/.test(command)) {
    voiceSessionActive = false;
    wakeMode = true;
    commandMode = false;

    if (recognitionStartTimer) {
      clearTimeout(recognitionStartTimer);
      recognitionStartTimer = null;
    }

    stopParticleAudioMeter();
    setActivity("VOICE LISTENING STOPPED");
    return true;
  }


  // Voice commands for Notes.
  const rawVoiceCommand = String(rawCommand || "").trim()
    .replace(/^[,.:;\s]+/, "");

  const saveVoiceNoteMatch = rawVoiceCommand.match(
    /^(?:please\s+)?(?:save|add|remember)(?:\s+(?:a|this))?\s+note\s*(?::|-|,)?\s*(.+)$/i
  );

  if (saveVoiceNoteMatch) {
    const noteText = saveVoiceNoteMatch[1].trim();
    if (!noteText || typeof window.jarvisSaveVoiceNote !== "function") return false;

    if (typeof window.jarvisOpenNotes === "function") {
      window.jarvisOpenNotes();
    }

    if (!window.jarvisSaveVoiceNote(noteText)) return false;

    wakeMode = true;
    commandMode = false;
    speak("Your note has been saved.", resumeWakeListening);
    return true;
  }

  if (/^(?:please\s+)?(?:show|open|display)(?:\s+me)?\s+(?:my\s+)?notes(?:\s+please)?$/.test(command)) {
    if (typeof window.jarvisOpenNotes !== "function" || !window.jarvisOpenNotes()) {
      return false;
    }

    window.jarvisPendingVoiceAction = "note";
    wakeMode = false;
    commandMode = true;

    speak("Notes are ready. What would you like me to add?", () => {
      if (voiceSessionActive) {
        wakeMode = false;
        commandMode = true;
        startRecognition();
      }
    });
    return true;
  }

  /* JARVIS VOICE TOOL COMMANDS */
  const toolNames = [
    { name: "calculator", aliases: "calculator" },
    { name: "notes", aliases: "notes|note|notes and tasks|notes tasks" },
    { name: "reminders", aliases: "reminders|reminder" },
    { name: "translator", aliases: "translator|translate" },
    { name: "brain-dump", aliases: "brain dump|brain-dump" },
    { name: "agent-center", aliases: "agent center|agent-center|ai agent center" }
  ];

  const openToolMatch = command.match(
    /^(?:please )?(?:open|show|launch|start) (?:the )?(.+?)(?: please)?$/
  );

  const closeToolMatch = command.match(
    /^(?:please )?(?:close|hide) (?:the )?(.+?)(?: please)?$/
  );

  const requestedTool = openToolMatch?.[1] || closeToolMatch?.[1];

  if (requestedTool) {
    const tool = toolNames.find(item =>
      item.aliases.split("|").includes(requestedTool)
    );

    if (tool) {
      const overlayIds = {
        "calculator": "calculatorOverlay",
        "notes": "notesOverlay",
        "reminders": "remindersOverlay",
        "translator": "translatorOverlay",
        "brain-dump": "brainDumpOverlay",
        "agent-center": "agentCenterOverlay"
      };

      const overlay = document.getElementById(overlayIds[tool.name]);

      if (!overlay) return false;

      if (closeToolMatch) {
        const closeButton = overlay.querySelector(".tool-close");
        if (closeButton) closeButton.click();
        overlay.hidden = true;
        speak("Closing " + requestedTool + ".", resumeWakeListening);
      } else {
        const toolButton = document.querySelector(
          '.tool-choice[data-tool="' + tool.name + '"]'
        );

        if (!toolButton) return false;

        window.jarvisLaunchingTool = true;
        try {
          toolButton.click();
        } finally {
          window.jarvisLaunchingTool = false;
        }

        if (tool.name === "notes") {
          window.jarvisPendingVoiceAction = "note";
          wakeMode = false;
          commandMode = true;
          speak("Notes are ready. What would you like me to add?", () => {
            if (voiceSessionActive) {
              wakeMode = false;
              commandMode = true;
              startRecognition();
            }
          });
        } else {
          speak("Opening " + requestedTool + ".", resumeWakeListening);
        }
      }

      if (closeToolMatch && tool.name === "notes") {
        window.jarvisPendingVoiceAction = null;
      }

      if (tool.name !== "notes" || closeToolMatch) {
        wakeMode = true;
        commandMode = false;
      }
      return true;
    }
  }

  const commands = [
    { pattern: /^(open )?chat$/, selector: "#keyboardToggle", reply: "Opening chat." },
    { pattern: /^(open )?camera$/, selector: '.drawer-item[data-action="camera"]', reply: "Opening camera." },
    { pattern: /^(open )?settings$/, selector: '.drawer-item[data-action="settings"]', reply: "Opening settings." },
    { pattern: /^(open )?tools$/, selector: '.drawer-item[data-action="tools"]', reply: "Opening tools." },
    { pattern: /^(open )?navigation$/, selector: '.drawer-item[data-action="navigation"]', reply: "Opening navigation." },
    { pattern: /^(go )?back$/, selector: "#chatBackButton", reply: "Going back." }
  ];

  const match = commands.find(item => item.pattern.test(command));
  if (!match) return false;

  const button = document.querySelector(match.selector);
  if (!button) return false;

  button.click();

  wakeMode = true;
  commandMode = false;

  speak(match.reply, resumeWakeListening);
  return true;
}

if (SpeechRecognition) {
  recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onstart = () => {
    recognitionStarting = false;
    recognitionRunning = true;
    voiceRestartPending = false;
    document.body.classList.add("listening");
    setActivity(
      commandMode ? "LISTENING FOR COMMAND" : "WAITING FOR HEY JARVIS",
      "listening"
    );
  };

  recognition.onresult = event => {
    const result = event.results[event.results.length - 1];
    if (!result) return;
    if (!result.isFinal) {
      // Particle movement now uses actual microphone audio level.
      return;
    }
    window.jarvisVoiceLevel = 0;

    const transcript = result[0].transcript.trim();
    if (!transcript) return;

    if (wakeMode && /^(?:(?:hey|hi|okay)\s+)?jarvis\b/i.test(transcript)) {
      const command = transcript.replace(
        /^(?:(?:hey|hi|okay)\s+)?jarvis\b/i,
        ""
      ).trim();

      recognition.stop();

      if (command && handleJarvisVoiceUiCommand(command)) {
        return;
      }

      wakeMode = false;
      commandMode = true;

      if (command) {
        sendMessage(command);
      } else {
        speak("Yes bro, tell me.", () => {
          if (voiceSessionActive) {
            commandMode = true;
            wakeMode = false;
            startRecognition();
          }
        });
      }
      return;
    }

    if (commandMode) {
      recognition.stop();

      if (window.jarvisPendingVoiceAction === "note") {
        const reply = transcript.trim();
        const normalized = reply.toLowerCase()
          .replace(/[.!?,]/g, "").trim();

        if (/^(cancel|cancel that|never mind|nevermind|stop)$/.test(normalized)) {
          window.jarvisPendingVoiceAction = null;
          commandMode = false;
          wakeMode = true;
          speak("Okay, I cancelled adding the note.", resumeWakeListening);
          return;
        }

        if (/^(lets chat|let us chat|back to chat|normal chat)$/.test(normalized)) {
          window.jarvisPendingVoiceAction = null;
          commandMode = false;
          wakeMode = true;
          speak("Back to our conversation.", resumeWakeListening);
          return;
        }

        if (typeof window.jarvisSaveVoiceNote === "function" &&
            window.jarvisSaveVoiceNote(reply)) {
          window.jarvisPendingVoiceAction = null;
          commandMode = false;
          wakeMode = true;
          speak("Your note has been saved.", resumeWakeListening);
        } else {
          commandMode = true;
          wakeMode = false;
          speak("I couldn't save that note. Please say it again.", () => {
            if (voiceSessionActive) startRecognition();
          });
        }
        return;
      }

      if (handleJarvisVoiceUiCommand(transcript)) return;

      commandMode = false;
      wakeMode = true;
      sendMessage(transcript);
    }
  };

  recognition.onerror = event => {
    if (backgroundVoiceActive && !backgroundVoicePausedForTap) return;
    setActivity("VOICE ERROR: " + event.error.toUpperCase());

    if (["not-allowed", "service-not-allowed", "audio-capture"].includes(event.error)) {
      voiceSessionActive = false;
      stopParticleAudioMeter();
      setActivity("MICROPHONE PERMISSION REQUIRED");
    }
  };

  recognition.onend = () => {
    recognitionRunning = false;
    recognitionStarting = false;
    document.body.classList.remove("listening");

    if (backgroundVoiceActive && !backgroundVoicePausedForTap) return;

    if (!voiceSessionActive) {
      if (recognitionStartTimer) {
        clearTimeout(recognitionStartTimer);
        recognitionStartTimer = null;
      }
      stopParticleAudioMeter();
      setActivity("VOICE LISTENING STOPPED");
      return;
    }

    if (voiceRestartPending) {
      voiceRestartPending = false;

      if (!busy && !isJarvisSpeaking()) {
        startRecognition();
      }
      return;
    }

    if (!busy && !isJarvisSpeaking()) {
      startRecognition();
    }
  };

  mic.addEventListener("click", (event) => {
    if (backgroundVoiceActive && !backgroundVoicePausedForTap && !event.isTrusted) return;

    if (backgroundVoiceActive && !backgroundVoicePausedForTap) {
      setActivity("PAUSING BACKGROUND VOICE...");
      if (window.AndroidApps?.pauseBackgroundVoiceForTap) {
        AndroidApps.pauseBackgroundVoiceForTap();
      } else {
        setActivity("BACKGROUND VOICE PAUSE UNAVAILABLE");
      }
      return;
    }

    if (voiceSessionActive) {
      voiceSessionActive = false;
      stopParticleAudioMeter();
      if (recognition && recognitionRunning) recognition.stop();

      if (backgroundVoiceActive && backgroundVoicePausedForTap) {
        backgroundVoicePausedForTap = false;
        setActivity("RESUMING BACKGROUND VOICE...");
        AndroidApps?.resumeBackgroundVoiceAfterTap?.();
      } else {
        setActivity("VOICE LISTENING STOPPED");
      }
      return;
    }

    voiceSessionActive = true;
    wakeMode = true;
    commandMode = false;
    startParticleAudioMeter();
    startRecognition();
  });

} else {
  mic.addEventListener("click", () => {
    addMessage("Voice recognition is not available in this browser.", "jarvis");
  });
}

if ("serviceWorker" in navigator) { window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {})); }
const cameraBtn = $("camera");
const cameraBox = $("cameraBox");
const cameraPreview = $("cameraPreview");
const cameraCanvas = $("cameraCanvas");
const visualAnalysisHud = $("visualAnalysisHud");
const visualHudStatus = $("visualHudStatus");

let cameraStream = null;

const visualHudLock = document.querySelector(".visual-hud-lock");
const cameraStage = document.querySelector(".camera-visual-stage");

let objectDetector = null;
let detectorLoading = null;
let trackingActive = false;
let trackingFrame = 0;
let lastDetectionAt = 0;
let lastSeenAt = 0;
let trackedBox = null;

async function loadObjectDetector() {
  if (objectDetector) return objectDetector;

  if (!detectorLoading) {
    detectorLoading = (async () => {
      const { FilesetResolver, ObjectDetector } =
        await import("/vision/vision_bundle.mjs");

      const vision = await FilesetResolver.forVisionTasks("/vision/wasm");

      objectDetector = await ObjectDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "/vision/efficientdet_lite0.tflite",
          delegate: "CPU"
        },
        runningMode: "VIDEO",
        maxResults: 5,
        scoreThreshold: 0.4
      });

      return objectDetector;
    })();
  }

  try {
    return await detectorLoading;
  } catch (error) {
    detectorLoading = null;
    throw error;
  }
}

function positionTrackingBox(box) {
  if (!box || !cameraStage || !cameraPreview.videoWidth) return;

  const stage = cameraStage.getBoundingClientRect();
  const vw = cameraPreview.videoWidth;
  const vh = cameraPreview.videoHeight;
  const scale = Math.max(stage.width / vw, stage.height / vh);
  const cropX = (vw * scale - stage.width) / 2;
  const cropY = (vh * scale - stage.height) / 2;

  const left = box.x * scale - cropX;
  const top = box.y * scale - cropY;
  const width = box.width * scale;
  const height = box.height * scale;

  const x = Math.max(0, Math.min(stage.width - 1, left));
  const y = Math.max(0, Math.min(stage.height - 1, top));

  visualHudLock.style.left = x + "px";
  visualHudLock.style.top = y + "px";
  visualHudLock.style.width = Math.max(1, Math.min(stage.width - x, width)) + "px";
  visualHudLock.style.height = Math.max(1, Math.min(stage.height - y, height)) + "px";
}

function resetTrackingBox() {
  trackedBox = null;
  visualHudLock.style.left = "28%";
  visualHudLock.style.top = "33%";
  visualHudLock.style.width = "44%";
  visualHudLock.style.height = "34%";
}

function runObjectTracking(now) {
  if (!trackingActive || !cameraStream) return;

  trackingFrame = requestAnimationFrame(runObjectTracking);
  if (now - lastDetectionAt < 300 || cameraPreview.readyState < 2) return;
  lastDetectionAt = now;

  try {
    const result = objectDetector.detectForVideo(cameraPreview, now);
    let best = null;
    let bestWeight = 0;

    for (const detection of result.detections || []) {
      const box = detection.boundingBox;
      const category = detection.categories?.[0];
      if (!box || !category || category.score < 0.4) continue;

      const area = box.width * box.height /
        (cameraPreview.videoWidth * cameraPreview.videoHeight);
      if (area < 0.006) continue;

      const weight = category.score * Math.sqrt(area);
      if (weight > bestWeight) {
        bestWeight = weight;
        best = { box, category };
      }
    }

    if (best) {
      const b = best.box;
      const fresh = {
        x: b.originX,
        y: b.originY,
        width: b.width,
        height: b.height
      };

      if (trackedBox) {
        for (const key of ["x", "y", "width", "height"]) {
          trackedBox[key] += (fresh[key] - trackedBox[key]) * 0.38;
        }
      } else {
        trackedBox = fresh;
      }

      lastSeenAt = now;
      positionTrackingBox(trackedBox);

      const name = best.category.displayName ||
        best.category.categoryName || "OBJECT";
      visualHudStatus.textContent =
        "ANALYZING " + String(name).toUpperCase().slice(0, 16);
    } else if (now - lastSeenAt > 900) {
      resetTrackingBox();
      visualHudStatus.textContent = "SEARCHING";
    }
  } catch (error) {
    console.warn("JARVIS object tracking:", error);
    visualHudStatus.textContent = "TRACKING UNAVAILABLE";
    stopObjectTracking();
  }
}

async function startObjectTracking() {
  if (trackingActive) return;

  resetTrackingBox();
  visualHudStatus.textContent = "LOADING TRACKER";

  try {
    await cameraPreview.play().catch(() => {});
    await loadObjectDetector();
    if (!cameraStream) return;

    trackingActive = true;
    lastDetectionAt = 0;
    lastSeenAt = 0;
    visualHudStatus.textContent = "SEARCHING";
    trackingFrame = requestAnimationFrame(runObjectTracking);
  } catch (error) {
    console.warn("JARVIS detector could not start:", error);
    visualHudStatus.textContent = "TRACKING UNAVAILABLE";
  }
}

function stopObjectTracking() {
  trackingActive = false;
  if (trackingFrame) cancelAnimationFrame(trackingFrame);
  trackingFrame = 0;
}

cameraBtn.addEventListener("click", async () => {
  try {
    if (cameraStream) {
      cameraBox.hidden = false;
      visualAnalysisHud.hidden = false;
      visualHudStatus.textContent = "SEARCHING";
      playJarvisTechSound("open");
      startObjectTracking();
      return;
    }

    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false
    });

    cameraPreview.srcObject = cameraStream;
    cameraBox.hidden = false;
    visualAnalysisHud.hidden = false;
    visualHudStatus.textContent = "SEARCHING";
    playJarvisTechSound("open");
    setActivity("CAMERA READY");
    startObjectTracking();
  } catch (error) {
    addMessage("Could not open camera. Please allow camera permission.", "jarvis");
    setActivity("CAMERA UNAVAILABLE");
  }
});

$("capturePhoto").addEventListener("click", async () => {
  if (!cameraStream || busy) return;

  if (!cameraPreview.videoWidth) {
    $("cameraResult").textContent = "Camera is not ready yet.";
    return;
  }

  const scale = Math.min(1, 1024 / cameraPreview.videoWidth);
  cameraCanvas.width = Math.round(cameraPreview.videoWidth * scale);
  cameraCanvas.height = Math.round(cameraPreview.videoHeight * scale);

  cameraCanvas.getContext("2d").drawImage(
    cameraPreview, 0, 0,
    cameraCanvas.width, cameraCanvas.height
  );

  const image = cameraCanvas.toDataURL("image/jpeg", 0.75);

  visualAnalysisHud.hidden = false;
  visualHudStatus.textContent = "ANALYZING";
  playJarvisTechSound("capture");
  setTimeout(() => playJarvisTechSound("focus"), 130);

  busy = true;
  $("capturePhoto").disabled = true;
  $("cameraResult").classList.remove("analysis-complete");
  $("cameraResult").textContent = "JARVIS is analyzing the image...";
  setActivity("ANALYZING IMAGE", "thinking");

  try {
    const response = await fetch("/api/vision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        prompt: "Analyze this image carefully. Describe the main subject first, then list visible objects and important details. Use short, clear separate lines. Do not guess details you cannot see."
      })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.reply || "Vision request failed.");

    addMessage(data.reply, "jarvis");
    const formattedResult = String(data.reply || "No description available.")
      .trim()
      .replace(/([.!?])\s+(?=[A-Z0-9])/g, "$1\n");
    $("cameraResult").textContent = formattedResult;
    $("cameraResult").classList.add("analysis-complete");
    visualHudStatus.textContent = "ANALYSIS COMPLETE";
    playJarvisTechSound("complete");
    setTimeout(() => { visualAnalysisHud.hidden = true; }, 1800);
    speak(data.reply);
  } catch (error) {
    $("cameraResult").textContent = "Image analysis failed.";
    visualHudStatus.textContent = "ANALYSIS FAILED";
    setTimeout(() => { visualAnalysisHud.hidden = true; }, 1800);
    addMessage(error.message || "JARVIS Vision could not analyze the image.", "jarvis");
  } finally {
    busy = false;
    $("capturePhoto").disabled = false;
    if (!window.speechSynthesis?.speaking) setActivity("READY WHEN YOU ARE");
  }
});


$("chooseImage").addEventListener("click", () => {
  $("imageUpload").click();
});

$("imageUpload").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    addMessage("Please select an image.", "jarvis");
    return;
  }

  if (file.size > 8 * 1024 * 1024) {
    addMessage("Please choose an image smaller than 8 MB.", "jarvis");
    event.target.value = "";
    return;
  }

  busy = true;
  visualAnalysisHud.hidden = false;
  visualHudStatus.textContent = "ANALYZING";
  playJarvisTechSound("focus");
  $("cameraResult").textContent = "JARVIS is analyzing your photo...";
  setActivity("ANALYZING IMAGE", "thinking");

  try {
    const image = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not read this image."));
      reader.readAsDataURL(file);
    });

    cameraBox.hidden = false;

    const response = await fetch("/api/vision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image,
        prompt: "Analyze this image carefully. Describe the main subject first, then list visible objects and important details. Use short, clear separate lines. Do not guess details you cannot see."
      })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.reply || "Vision request failed.");

    addMessage(data.reply, "jarvis");
    $("cameraResult").textContent = String(data.reply || "No description available.")
      .trim()
      .replace(/([.!?])\s+(?=[A-Z0-9])/g, "$1\n");

    visualHudStatus.textContent = "ANALYSIS COMPLETE";
    playJarvisTechSound("complete");
    setTimeout(() => { visualAnalysisHud.hidden = true; }, 1800);
    speak(data.reply);
  } catch (error) {
    $("cameraResult").textContent = "Image analysis failed.";
    visualHudStatus.textContent = "ANALYSIS FAILED";
    setTimeout(() => { visualAnalysisHud.hidden = true; }, 1800);
    addMessage(error.message || "JARVIS could not analyze this image.", "jarvis");
  } finally {
    busy = false;
    event.target.value = "";
    if (!window.speechSynthesis?.speaking) setActivity("READY WHEN YOU ARE");
  }
});

$("closeCamera").addEventListener("click", () => {
  stopObjectTracking();
  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }

  cameraPreview.srcObject = null;
  cameraBox.hidden = true;
  visualAnalysisHud.hidden = true;
  playJarvisTechSound("close");
  $("cameraResult").textContent = "";
});

const destinationInput = $("destination");
const navigateButton = $("navigate");
const navStatus = $("navStatus");
const closeNavigation = $("closeNavigation");

closeNavigation.addEventListener("click", () => {
  $("navigation").style.display = "none";
  navStatus.textContent = "";
  playJarvisTechSound("close");
});


navigateButton.addEventListener("click", () => {
  const destination = destinationInput.value.trim();

  if (!destination) {
    navStatus.textContent = "Please enter a destination.";
    return;
  }

  if (!navigator.geolocation) {
    navStatus.textContent = "Location is not supported.";
    return;
  }

  navStatus.textContent = "Getting your location...";

  navigator.geolocation.getCurrentPosition(
    position => {
      const { latitude, longitude } = position.coords;

      const mapsUrl =
        "https://www.google.com/maps/dir/?api=1&origin=" +
        encodeURIComponent(`${latitude},${longitude}`) +
        "&destination=" + encodeURIComponent(destination) +
        "&travelmode=driving";

      navStatus.textContent = "Opening Google Maps...";
      window.open(mapsUrl, "_blank");
    },
    () => {
      navStatus.textContent =
        "Location unavailable. Please allow GPS permission.";
    },
    { enableHighAccuracy: true, timeout: 15000 }
  );
});


// JARVIS 2.4 DRAWER CONTROLS
const drawer = $("jarvisDrawer");
const drawerOverlay = $("drawerOverlay");
const drawerClose = $("drawerClose");
const drawerOpen = $("drawerOpen");

function openJarvisDrawer() {
  drawer.classList.add("open");
  drawerOverlay.hidden = false;
  drawer.setAttribute("aria-hidden", "false");
  document.body.classList.add("drawer-open");
  drawerOpen?.setAttribute("aria-expanded", "true");
  playJarvisTechSound("open");
}

function closeJarvisDrawer() {
  if (!drawer.classList.contains("open")) return;
  drawer.classList.remove("open");
  drawerOverlay.hidden = true;
  drawer.setAttribute("aria-hidden", "true");
  document.body.classList.remove("drawer-open");
  drawerOpen?.setAttribute("aria-expanded", "false");
  playJarvisTechSound("close");
}

drawerOpen?.addEventListener("click", openJarvisDrawer);
drawerClose.addEventListener("click", closeJarvisDrawer);
drawerOverlay.addEventListener("click", closeJarvisDrawer);

// JARVIS HOLOGRAPHIC DASHBOARD CONTROLS
const dashboard = $("jarvisDashboard");
const dashboardOpen = $("dashboardOpen");
const dashboardClose = $("closeDashboard");

// JARVIS LOCAL ELECTRONIC SOUND ENGINE
let jarvisAudioContext = null;
const techSoundSetting = $("jarvisTechSound");

try {
  techSoundSetting.value =
    localStorage.getItem("jarvisTechSound") === "off" ? "off" : "on";
} catch (_) {}

techSoundSetting?.addEventListener("change", () => {
  try {
    localStorage.setItem("jarvisTechSound", techSoundSetting.value);
  } catch (_) {}
  if (techSoundSetting.value === "on") playJarvisTechSound("tap");
});

function getJarvisVoiceVolume() {
  try {
    const value = Number(localStorage.getItem("jarvisVoiceVolume"));
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value / 100)) : 1;
  } catch (_) { return 1; }
}

function getJarvisSpeechRate() {
  try {
    const value = Number(localStorage.getItem("jarvisSpeechRate"));
    return Number.isFinite(value) && value > 0
      ? Math.max(0.75, Math.min(1.5, value)) : 0.95;
  } catch (_) { return 0.95; }
}

const speechRateSetting = $("jarvisSpeechRate");
const speechRateValue = $("jarvisSpeechRateValue");
const voiceVolumeSetting = $("jarvisVoiceVolume");
const voiceVolumeValue = $("jarvisVoiceVolumeValue");

if (speechRateSetting) {
  speechRateSetting.value = String(getJarvisSpeechRate());
  if (speechRateValue) speechRateValue.textContent = getJarvisSpeechRate().toFixed(2) + "×";
  speechRateSetting.addEventListener("input", () => {
    const value = Number(speechRateSetting.value);
    try { localStorage.setItem("jarvisSpeechRate", String(value)); } catch (_) {}
    if (speechRateValue) speechRateValue.textContent = value.toFixed(2) + "×";
  });
}

if (voiceVolumeSetting) {
  voiceVolumeSetting.value = String(Math.round(getJarvisVoiceVolume() * 100));
  if (voiceVolumeValue) voiceVolumeValue.textContent = voiceVolumeSetting.value + "%";
  voiceVolumeSetting.addEventListener("input", () => {
    const value = Number(voiceVolumeSetting.value);
    try { localStorage.setItem("jarvisVoiceVolume", String(value)); } catch (_) {}
    if (voiceVolumeValue) voiceVolumeValue.textContent = value + "%";
    if (fishAudioPlayer) fishAudioPlayer.volume = value / 100;
  });
}


function playJarvisTechSound(kind) {
  try {
    if (localStorage.getItem("jarvisTechSound") === "off") return;
  } catch (_) {}

  try {
    const AudioContextClass =
      window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    jarvisAudioContext ||= new AudioContextClass();
    const ctx = jarvisAudioContext;

    if (ctx.state === "suspended") ctx.resume().catch(() => {});

    const now = ctx.currentTime;

    function tone(startFreq, endFreq, duration, delay = 0,
                  volume = 0.018, wave = "sine") {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = now + delay;
      volume = Math.min(volume * 2.8, 0.075);

      oscillator.type = wave;
      oscillator.frequency.setValueAtTime(startFreq, start);
      oscillator.frequency.exponentialRampToValueAtTime(
        Math.max(1, endFreq), start + duration
      );

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(volume, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + duration + 0.02);
    }

    if (kind === "open") {
      tone(240, 520, 0.25, 0, 0.026, "sawtooth");
      tone(520, 1040, 0.24, 0.10, 0.020, "triangle");
      tone(1040, 1480, 0.16, 0.25, 0.014, "sine");
      tone(95, 210, 0.32, 0, 0.024, "sine");
      tone(180, 420, 0.30, 0, 0.025, "sine");
    } else if (kind === "close") {
      tone(980, 560, 0.16, 0, 0.023, "triangle");
      tone(560, 240, 0.25, 0.09, 0.019, "sawtooth");
      tone(300, 110, 0.22, 0.15, 0.026, "sine");
      tone(120, 65, 0.24, 0.08, 0.020, "triangle");
    } else if (kind === "tap") {
      tone(1050, 720, 0.085, 0, 0.020, "triangle");
      tone(1450, 1100, 0.055, 0.025, 0.008, "sine");
    } else if (kind === "launch") {
      tone(440, 880, 0.16, 0, 0.016, "triangle");
      tone(880, 700, 0.12, 0.12, 0.010);
    } else if (kind === "capture") {
      tone(1150, 720, 0.09, 0, 0.020, "triangle");
    } else if (kind === "focus") {
      tone(520, 1040, 0.18, 0, 0.016, "sine");
      tone(1040, 1320, 0.12, 0.16, 0.012, "triangle");
    } else if (kind === "complete") {
      tone(660, 990, 0.13, 0, 0.018, "triangle");
      tone(990, 1320, 0.18, 0.13, 0.016, "sine");
    }
  } catch (error) {
    console.debug("JARVIS sound unavailable:", error);
  }
}

function openJarvisDashboard() {
  if (!dashboard) return;

  if (dashboard.__jarvisCloseTimer) {
    clearTimeout(dashboard.__jarvisCloseTimer);
    dashboard.__jarvisCloseTimer = null;
  }

  dashboard.classList.remove("jarvis-closing");
  dashboard.hidden = false;

  dashboard.classList.remove("jarvis-dashboard-opening");
  void dashboard.offsetWidth;
  dashboard.classList.add("jarvis-dashboard-opening");

  playJarvisTechSound("open");
}

function closeJarvisDashboard() {
  if (!dashboard || dashboard.hidden ||
      dashboard.classList.contains("jarvis-closing")) return;

  dashboard.classList.remove("jarvis-dashboard-opening");
  dashboard.classList.add("jarvis-closing");
  playJarvisTechSound("close");

  dashboard.__jarvisCloseTimer = setTimeout(() => {
    if (dashboard.classList.contains("jarvis-closing")) {
      dashboard.hidden = true;
      dashboard.classList.remove("jarvis-closing");
    }
    dashboard.__jarvisCloseTimer = null;
  }, 280);
}

dashboardOpen?.addEventListener("click", openJarvisDashboard);
dashboardClose?.addEventListener("click", closeJarvisDashboard);

dashboard?.addEventListener("click", event => {
  if (event.target === dashboard) closeJarvisDashboard();
});


// Reliable JARVIS touch-swipe drawer controls
let startX = 0;
let startY = 0;

document.addEventListener("touchstart", event => {
  const t = event.changedTouches[0];
  startX = t.clientX;
  startY = t.clientY;
}, { passive: true });

document.addEventListener("touchend", event => {
  const t = event.changedTouches[0];
  const dx = t.clientX - startX;
  const dy = t.clientY - startY;

  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.3) return;

  if (!drawer.classList.contains("open") && startX < 80 && dx > 0) {
    openJarvisDrawer();
  } else if (drawer.classList.contains("open") && dx < 0) {
    closeJarvisDrawer();
  }
}, { passive: true });




$("closeSettings")?.addEventListener("click", () => {
  $("settingsPanel").hidden = true;
});

window.jarvisOnBackgroundVoicePaused = function () {
  if (!backgroundVoiceActive) return;

  backgroundVoicePausedForTap = true;
  voiceSessionActive = true;
  wakeMode = true;
  commandMode = false;
  startParticleAudioMeter();
  setActivity("VOICE LISTENING ACTIVE");
  startRecognition();
};

window.jarvisOnBackgroundVoiceResumed = function () {
  backgroundVoicePausedForTap = false;
  voiceSessionActive = false;
  stopParticleAudioMeter();
  setActivity("BACKGROUND VOICE ACTIVE");
};

window.jarvisOnBackgroundVoiceStopped = function () {
  backgroundVoiceActive = false;
  backgroundVoicePausedForTap = false;

  const toggle = $("backgroundVoiceToggle");
  const status = $("backgroundVoiceStatus");

  if (toggle) toggle.checked = false;
  if (status) status.textContent = "Background voice stopped.";

  if (foregroundVoiceWasActive) {
    foregroundVoiceWasActive = false;
    voiceSessionActive = true;
    wakeMode = true;
    commandMode = false;
    startParticleAudioMeter();
    startRecognition();
  } else {
    voiceSessionActive = false;
    stopParticleAudioMeter();
    setActivity("VOICE LISTENING STOPPED");
  }
};

window.jarvisOnBackgroundVoicePermissionDenied = function () {
  backgroundVoiceActive = false;
  backgroundVoicePausedForTap = false;

  const toggle = $("backgroundVoiceToggle");
  const status = $("backgroundVoiceStatus");

  if (toggle) toggle.checked = false;
  if (status) status.textContent = "Microphone permission denied.";

  if (foregroundVoiceWasActive) {
    foregroundVoiceWasActive = false;
    voiceSessionActive = true;
    wakeMode = true;
    commandMode = false;
    startParticleAudioMeter();
    startRecognition();
  }
};

$("backgroundVoiceToggle")?.addEventListener("change", () => {
  const toggle = $("backgroundVoiceToggle");
  const status = $("backgroundVoiceStatus");

  if (!window.AndroidApps?.setBackgroundVoice) {
    toggle.checked = false;
    status.textContent = "Available only in the installed Android app.";
    return;
  }

  if (toggle.checked) {
    foregroundVoiceWasActive = voiceSessionActive;
    backgroundVoiceActive = true;

    voiceSessionActive = false;
    voiceRestartPending = false;

    if (recognitionStartTimer) {
      clearTimeout(recognitionStartTimer);
      recognitionStartTimer = null;
    }

    stopParticleAudioMeter();

    if (recognitionRunning || recognitionStarting) {
      try {
        recognition.stop();
      } catch (error) {
        console.warn("Foreground voice handoff:", error);
      }
    }

    status.textContent = "Starting background voice...";

  } else {
    status.textContent = "Stopping background voice...";
  }

  try {
    window.AndroidApps.setBackgroundVoice(toggle.checked);
  } catch (error) {
    console.error("Background voice request failed:", error);

    if (toggle.checked) {
      window.jarvisOnBackgroundVoicePermissionDenied();
    }
  }
});


function openRecentChats() {
  const panel = $("recentChatsPanel");
  const list = $("recentChatsList");
  const chats = JSON.parse(localStorage.getItem(CHAT_STORAGE_KEY) || "[]");

  list.replaceChildren();

  if (!chats.length) {
    const empty = document.createElement("p");
    empty.textContent = "No saved conversations yet.";
    list.appendChild(empty);
  }

  chats.forEach(chat => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "recent-chat-item";
    button.textContent = chat.title || "New conversation";
    button.addEventListener("click", () => {
      currentConversationId = chat.id;
      currentConversation = [...chat.messages];
      messages.replaceChildren();

      isRestoringConversation = true;
      currentConversation.forEach(message => {
        addMessage(message.text, message.who, message.imageUrl, message.sources);
      });
      isRestoringConversation = false;

      panel.hidden = true;
      messages.scrollTop = messages.scrollHeight;
    });
    list.appendChild(button);
  });

  panel.hidden = false;
  panel.scrollIntoView({ behavior: "smooth" });
}

$("closeRecentChats")?.addEventListener("click", () => {
  $("recentChatsPanel").hidden = true;
});


// Place each submenu directly below its own drawer menu item.
const settingsMenuItem = document.querySelector('.drawer-item[data-action="settings"]');

if (settingsMenuItem && $("settingsPanel")) {
  settingsMenuItem.insertAdjacentElement("afterend", $("settingsPanel"));
}

const updateCenterMenuItem = document.querySelector('.drawer-item[data-action="update-center"]');

if (updateCenterMenuItem && $("updateCenterPanel")) {
  updateCenterMenuItem.insertAdjacentElement("afterend", $("updateCenterPanel"));
}

const toolsMenuItem = document.querySelector('.drawer-item[data-action="tools"]');
const jarvisChatArea = document.querySelector(".chat-area");
const jarvisComposerForm = document.getElementById("form");

if (jarvisChatArea && jarvisComposerForm && $("toolsPanel")) {
  jarvisChatArea.insertBefore($("toolsPanel"), jarvisComposerForm);

/* JARVIS INLINE TOOL WORKSPACE */
(() => {
  const chat = document.querySelector(".chat-area");
  const composerTools = document.getElementById("jarvisComposerTools");
  const composer = document.getElementById("form");

  if (!chat || !composer) {
    console.warn("JARVIS inline workspace: chat container unavailable.");
    return;
  }

  const toolIds = [
    "agentCenterOverlay",
    "brainDumpOverlay",
    "notesOverlay",
    "calculatorOverlay",
    "remindersOverlay",
    "translatorOverlay"
  ];

  const insertionPoint = composerTools || composer;

  toolIds.forEach(id => {
    const tool = document.getElementById(id);
    if (tool) chat.insertBefore(tool, insertionPoint);
  });
})();

}



// JARVIS GLASS WEB SEARCH AND BROWSER
(() => {
  const overlay = $("webBrowserOverlay");
  const frame = $("browserFrame");
  const address = $("browserAddress");
  const status = $("browserStatus");
  const resultsBox = $("browserResults");

  if (!overlay || !frame || !address || !status || !resultsBox) return;

  let history = [];
  let historyIndex = -1;
  let currentUrl = "";
  let currentQuery = "";

  function saveHistory(type, value) {
    history = history.slice(0, historyIndex + 1);
    history.push({ type, value });
    historyIndex = history.length - 1;
  }

  function showPage(url, save = true) {
    currentUrl = url;
    currentQuery = "";
    address.value = url;

    resultsBox.hidden = true;
    frame.hidden = false;
    status.textContent = "Loading website…";
    frame.src = url;

    if (save) saveHistory("page", url);
  }

  async function searchWeb(query, save = true) {
    query = String(query || "").trim();
    if (!query) return;

    currentUrl = "";
    currentQuery = query;
    address.value = query;

    frame.hidden = true;
    resultsBox.hidden = false;
    resultsBox.replaceChildren();

    const loading = document.createElement("div");
    loading.className = "browser-empty-state";
    loading.textContent = "Searching the web…";
    resultsBox.appendChild(loading);
    status.textContent = "JARVIS is searching…";

    if (save) saveHistory("search", query);

    try {
      const response = await fetch("/api/search?q=" + encodeURIComponent(query));
      const data = await response.json();

      if (!response.ok) throw new Error(data.error || "Search failed");

      resultsBox.replaceChildren();

      const heading = document.createElement("div");
      heading.className = "browser-results-heading";
      heading.textContent = "SEARCH RESULTS";
      resultsBox.appendChild(heading);

      if (!data.results || !data.results.length) {
        const empty = document.createElement("div");
        empty.className = "browser-empty-state";
        empty.textContent = "No results found. Try another search.";
        resultsBox.appendChild(empty);
        status.textContent = "Search completed.";
        return;
      }

      data.results.forEach(item => {
        let url;

        try {
          url = new URL(item.url);
          if (!["http:", "https:"].includes(url.protocol)) return;
        } catch {
          return;
        }

        const card = document.createElement("article");
        card.className = "browser-result-card";

        const link = document.createElement("a");
        link.className = "browser-result-title";
        link.href = url.href;
        link.textContent = item.title || url.hostname;
        link.addEventListener("click", event => {
          event.preventDefault();
          showPage(url.href);
        });

        const domain = document.createElement("div");
        domain.className = "browser-result-domain";
        domain.textContent = url.hostname;

        const description = document.createElement("p");
        description.className = "browser-result-description";
        description.textContent = item.description || "Open this website to explore more information.";

        card.append(link, domain, description);
        resultsBox.appendChild(card);
      });

      status.textContent = data.results.length + " search results found.";
    } catch (error) {
      console.error("JARVIS Search:", error);
      resultsBox.replaceChildren();

      const message = document.createElement("div");
      message.className = "browser-empty-state";
      message.textContent = "Search unavailable. Check your connection and try again.";
      resultsBox.appendChild(message);

      status.textContent = "Search failed.";
    }
  }

  function navigateBrowser(value, save = true) {
    const raw = String(value || "").trim();
    if (!raw) return;

    let destination;

    try {
      if (/^https?:\/\//i.test(raw)) {
        destination = new URL(raw);
      } else if (/^[a-z0-9.-]+\.[a-z]{2,}([/:?#].*)?$/i.test(raw)) {
        destination = new URL("https://" + raw);
      } else {
        searchWeb(raw, save);
        return;
      }
    } catch {
      status.textContent = "Please enter a valid website or search term.";
      return;
    }

    if (!["http:", "https:"].includes(destination.protocol)) {
      status.textContent = "Only HTTP and HTTPS websites are supported.";
      return;
    }

    showPage(destination.href, save);
  }

  function openWebBrowser() {
    overlay.hidden = false;
    address.focus();

    if (historyIndex < 0) {
      searchWeb("JARVIS");
    }
  }

  function restoreHistory(entry) {
    if (!entry) return;

    if (entry.type === "search") {
      searchWeb(entry.value, false);
    } else {
      showPage(entry.value, false);
    }
  }

  $("browserForm").addEventListener("submit", event => {
    event.preventDefault();
    navigateBrowser(address.value);
  });

  $("browserClose").addEventListener("click", () => {
    overlay.hidden = true;
  });

  $("browserRefresh").addEventListener("click", () => {
    if (currentQuery) {
      searchWeb(currentQuery, false);
    } else if (currentUrl) {
      status.textContent = "Refreshing…";
      frame.src = currentUrl;
    }
  });

  $("browserBack").addEventListener("click", () => {
    if (historyIndex > 0) {
      historyIndex--;
      restoreHistory(history[historyIndex]);
    }
  });

  $("browserForward").addEventListener("click", () => {
    if (historyIndex < history.length - 1) {
      historyIndex++;
      restoreHistory(history[historyIndex]);
    }
  });

  $("browserExternal").addEventListener("click", () => {
    if (currentUrl) window.open(currentUrl, "_blank", "noopener");
  });

  frame.addEventListener("load", () => {
    if (!frame.hidden) {
      status.textContent =
        "Page loaded. If the website blocks embedded viewing, use Open externally.";
    }
  });

  window.openJarvisWebBrowser = openWebBrowser;
})();
document.querySelectorAll(".drawer-item").forEach(button => {
  button.addEventListener("click", () => {
    const action = button.dataset.action;
    const isPanel = ["settings", "tools", "update-center"].includes(action);

    if (!isPanel) {
      closeJarvisDrawer();
    }

    document.querySelectorAll(".drawer-item").forEach(item => {
      item.classList.toggle("active", item === button && isPanel);
    });

    switch (action) {
      case "new-chat":
        $("clear").click();
        $("prompt").focus();
        break;

      case "camera":
        $("camera").click();
        break;

      case "navigation":
        $("navigation").style.display = "block";
        window.dispatchEvent(new Event("jarvis:navigation-open"));
        $("destination").focus();
        playJarvisTechSound("open");
        break;

      case "recent":
        openRecentChats();
        break;

        addMessage("Image gallery is coming soon.", "jarvis");
  break;case "images":
        addMessage("Image gallery is coming soon.", "jarvis");
        break;
case "gesture":
  $("gestureOverlay").hidden = false;
  $("toolsPanel").hidden = true;
  $("settingsPanel").hidden = true;
  $("updateCenterPanel").hidden = true;
  playJarvisTechSound("open");
  break;
      case "search":
        window.openJarvisWebBrowser?.();
        break;
      case "tools": {
        const opening = $("toolsPanel").hidden;
        $("toolsPanel").hidden = !opening;
        $("settingsPanel").hidden = true;
        $("updateCenterPanel").hidden = true;

        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.toggle("active", opening && item === button);
        });
        break;
      }

      case "update-center": {
        const opening = $("updateCenterPanel").hidden;
        $("updateCenterPanel").hidden = !opening;
        $("settingsPanel").hidden = true;
        $("toolsPanel").hidden = true;

        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.toggle("active", opening && item === button);
        });
        break;
      }

      case "settings": {
        const opening = $("settingsPanel").hidden;
        $("settingsPanel").hidden = !opening;
        $("toolsPanel").hidden = true;
        $("updateCenterPanel").hidden = true;
        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.toggle("active", opening && item === button);
        });
        break;
      }
    }
  });
});



// JARVIS DASHBOARD TILE ACTIONS
document.querySelectorAll(".hud-item").forEach(button => {
  button.addEventListener("click", () => {
    const action = button.dataset.hud;
    playJarvisTechSound("tap");
    closeJarvisDashboard();

    switch (action) {
      case "camera":
        $("camera").click();
        break;
      case "conversation":
        $("mic").click();
        break;
      case "navigation":
      case "settings":
      case "images":
      case "search":
      case "tools": {
        const drawerButton = document.querySelector(
          `.drawer-item[data-action="${action === "settings" ? "settings" : action}"]`
        );
        drawerButton?.click();
        break;
      }
      case "sms":
        window.openJarvisSmsCentre?.();
        break;
      case "phone":
        window.openJarvisDialPad?.();
        break;
      case "holo-remote": {
        const holo = $("holoRemoteOverlay");
        if (holo) {
          holo.hidden = false;
          window.showHoloScreen?.("home", true);
        }
        break;
      }
    }
  });
});


// JARVIS SMS CENTRE - INTERFACE
(() => {
  const overlay = $("smsCentreOverlay");
  if (!overlay) return;

  const closeButton = $("smsCentreClose");
  const tabs = [...overlay.querySelectorAll("[data-sms-tab]")];
  const views = [...overlay.querySelectorAll("[data-sms-view]")];

  function showSmsView(name) {
    tabs.forEach(tab => {
      const active = tab.dataset.smsTab === name;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    views.forEach(view => {
      view.hidden = view.dataset.smsView !== name;
    });
  }

  function updateSmsStatus() {
    const statusText = overlay.querySelector(".sms-status span:last-child");
    if (!statusText) return;

    try {
      const isDefault = Boolean(
        window.AndroidApps?.isDefaultSmsApp?.()
      );

      statusText.textContent = isDefault
        ? "J.A.R.V.I.S. IS THE DEFAULT SMS APP"
        : "DEFAULT SMS APP SETUP REQUIRED";
    } catch (error) {
      statusText.textContent = "ANDROID SMS STATUS UNAVAILABLE";
    }
  }

  window.openJarvisSmsCentre = () => {
    overlay.hidden = false;
    showSmsView("inbox");
    updateSmsStatus();
  };

  const defaultSmsButton = $("smsDefaultButton");
  const setupHint = $("smsSetupHint");

  defaultSmsButton?.addEventListener("click", () => {
    if (setupHint) {
      setupHint.textContent =
        "SMS integration is still being completed. Default-app setup is not available yet.";
    }
    return;

    try {
      if (!window.AndroidApps?.requestDefaultSmsRole) {
        if (setupHint) {
          setupHint.textContent = "Open J.A.R.V.I.S. inside the Android app to configure SMS.";
        }
        return;
      }

      window.AndroidApps.requestDefaultSmsRole();

      if (setupHint) {
        setupHint.textContent = "Waiting for Android's confirmation...";
      }
    } catch (error) {
      if (setupHint) {
        setupHint.textContent = "Could not open Android SMS setup.";
      }
    }
  });

  window.onJarvisSmsRoleResult = accepted => {
    updateSmsStatus();

    if (setupHint) {
      setupHint.textContent = accepted
        ? "J.A.R.V.I.S. is now your default SMS app."
        : "Selection not completed. You can try again.";
    }
  };

  function closeSmsCentre() {
    overlay.hidden = true;
  }

  closeButton?.addEventListener("click", closeSmsCentre);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeSmsCentre();
  });

  tabs.forEach(tab => {
    tab.addEventListener("click", () => showSmsView(tab.dataset.smsTab));
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !overlay.hidden) closeSmsCentre();
  });
})();

// HOLO REMOTE PANEL NAVIGATION
(() => {
  const holo = $("holoRemoteOverlay");
  const close = $("holoClose");
  if (!holo) return;

  const views = {
    home: "holoHomeView",
    tv: "holoTvView",
    ac: "holoAcView",
    fans: "holoGenericView",
    audio: "holoGenericView",
    lights: "holoGenericView",
    plugs: "holoGenericView",
    security: "holoGenericView",
    sensors: "holoGenericView",
    other: "holoGenericView",
    touchpad: "holoTouchpadView",
    keyboard: "holoKeyboardView",
    tvbuttons: "holoTvbuttonsView",
    apps: "holoAppsView"
  };

  const titles = {
    fans: "FAN CONTROL",
    audio: "AUDIO CONTROL",
    lights: "LIGHT CONTROL",
    plugs: "SMART PLUG CONTROL",
    security: "SECURITY DEVICES",
    sensors: "SENSOR NETWORK",
    other: "OTHER DEVICES"
  };

  let history = [];
  let current = "home";
  let temperature = 24;

  function checkHoloIr() {
    const status = $("holoIrStatus");
    const indicator = $("holoIrIndicator");
    if (!status) return;

    if (!window.AndroidApps ||
        typeof AndroidApps.hasIrBlaster !== "function") {
      status.textContent = "HARDWARE CHECK AVAILABLE IN ANDROID APP";
      if (indicator) indicator.textContent = "◉";
      return;
    }

    try {
      const supported = AndroidApps.hasIrBlaster();
      status.textContent = AndroidApps.getIrStatus();
      if (indicator) {
        indicator.textContent = supported ? "●" : "○";
      }
    } catch (error) {
      status.textContent = "IR HARDWARE CHECK FAILED";
      if (indicator) indicator.textContent = "○";
    }
  }

  function showScreen(name, reset = false) {
    const id = views[name];
    const target = id && document.getElementById(id);
    if (!target) return;

    if (reset) history = [];
    else history.push(current);

    current = name;

    Object.values(views).forEach(viewId => {
      const el = document.getElementById(viewId);
      if (el) el.hidden = true;
    });

    target.hidden = false;
    if (name === "home") checkHoloIr();

    if (target.id === "holoGenericView") {
      $("holoGenericTitle").textContent = titles[name] || "DEVICE CONTROL";
    }
  }

  function goBack() {
    const previous = history.pop() || (current === "home" ? "home" : "home");
    showScreen(previous, true);
  }

  window.showHoloScreen = showScreen;

  function closeHoloRemote() {
    holo.hidden = true;
    showScreen("home", true);
  }

  close?.addEventListener("click", closeHoloRemote);

  holo.addEventListener("click", event => {
    if (event.target === holo) closeHoloRemote();

    const screenButton = event.target.closest("[data-holo-screen]");
    if (screenButton) {
      showScreen(screenButton.dataset.holoScreen);
      return;
    }

    if (event.target.closest("[data-holo-back]")) {
      goBack();
      return;
    }

    const keyButton = event.target.closest("[data-holo-key]");
    if (keyButton) {
      const input = $("holoKeyboardInput");
      if (!input) return;
      const key = keyButton.dataset.holoKey;

      if (key === "SPACE") input.value += " ";
      else if (key === "BACKSPACE") input.value = input.value.slice(0, -1);
      else input.value += key;

      input.focus();
      return;
    }

    const actionButton = event.target.closest("[data-holo-action]");
    if (actionButton) {
      const action = actionButton.dataset.holoAction;
      const status = $("holoConnectionStatus");

      if (action === "ac-up" || action === "ac-down") {
        temperature = Math.max(16, Math.min(30,
          temperature + (action === "ac-up" ? 1 : -1)));
        $("holoAcTemperature").textContent = temperature + "°C";
      }

      if (action === "refresh-audio-outputs") {
        const list = $("holoAudioOutputs");
        if (!list) return;

        list.replaceChildren();

        if (!window.AndroidApps ||
            typeof AndroidApps.getAvailableAudioOutputs !== "function") {
          list.textContent = "AUDIO OUTPUT CHECK REQUIRES THE JARVIS ANDROID APP.";
          if (status) status.textContent = "AUDIO CHECK UNAVAILABLE";
          return;
        }

        try {
          const result = JSON.parse(
            AndroidApps.getAvailableAudioOutputs()
          );

          if (result.error) {
            list.textContent = result.error;
            if (status) status.textContent = "AUDIO OUTPUT CHECK FAILED";
            return;
          }

          const outputs = result.outputs || [];
          const bluetoothOutputs = outputs.filter(item => item.bluetooth);

          if (bluetoothOutputs.length === 0) {
            const empty = document.createElement("p");
            empty.textContent = "NO BLUETOOTH AUDIO OUTPUTS DETECTED.";
            list.appendChild(empty);
          }

          bluetoothOutputs.forEach(output => {
            const item = document.createElement("div");
            item.className = "holo-bluetooth-device";

            const name = document.createElement("strong");
            name.textContent = output.name || "Bluetooth audio device";

            const type = document.createElement("span");
            type.textContent = "BLUETOOTH OUTPUT DETECTED";

            item.append(name, type);
            list.appendChild(item);
          });

          const note = document.createElement("p");
          note.className = "holo-dual-audio-note";
          note.textContent =
            "SIMULTANEOUS BLUETOOTH MEDIA PLAYBACK IS NOT CONFIRMED BY ANDROID. DETECTED OUTPUTS DO NOT NECESSARILY MEAN THEY ARE BOTH PLAYING.";
          list.appendChild(note);

          if (status) {
            status.textContent =
              bluetoothOutputs.length +
              " BLUETOOTH AUDIO OUTPUT(S) DETECTED";
          }
        } catch (error) {
          list.textContent = "COULD NOT READ AUDIO OUTPUTS.";
          if (status) status.textContent = "AUDIO OUTPUT ERROR";
        }

        return;
      }

      if (action === "refresh-bluetooth") {
        const list = $("holoBluetoothDevices");
        if (!list) return;

        const renderConnectedDevices = result => {
          list.replaceChildren();

          if (result.permissionRequired) {
            list.textContent = "ALLOW BLUETOOTH PERMISSION, THEN REFRESH.";
            if (status) status.textContent = "BLUETOOTH PERMISSION REQUIRED";
            return;
          }

          if (result.enabled === false) {
            list.textContent = "BLUETOOTH IS OFF. TURN IT ON IN ANDROID SETTINGS.";
            if (status) status.textContent = "BLUETOOTH IS OFF";
            return;
          }

          if (result.available === false || result.error) {
            list.textContent = result.error || "BLUETOOTH IS NOT AVAILABLE.";
            if (status) status.textContent = "BLUETOOTH UNAVAILABLE";
            return;
          }

          if (result.checking) {
            list.textContent = "CHECKING ACTIVE CONNECTIONS...";
            if (status) status.textContent = "SEARCHING CONNECTED PROFILES";
            return;
          }

          const devices = result.devices || [];

          if (devices.length === 0) {
            list.textContent = "NO CURRENTLY CONNECTED DEVICES FOUND.";
            if (status) status.textContent = "NO ACTIVE BLUETOOTH CONNECTIONS";
            return;
          }

          devices.forEach(device => {
            const item = document.createElement("div");
            item.className = "holo-bluetooth-device";

            const name = document.createElement("strong");
            name.textContent = device.name || "Bluetooth device";

            const state = document.createElement("span");
            state.textContent = "● CONNECTED";

            item.append(name, state);
            list.appendChild(item);
          });

          if (status) {
            status.textContent = devices.length +
              " ACTIVE BLUETOOTH CONNECTION(S)";
          }
        };

        window.jarvisBluetoothConnectedDevicesUpdated =
          renderConnectedDevices;

        if (!window.AndroidApps ||
            typeof AndroidApps.getBluetoothConnectedDevices !== "function") {
          renderConnectedDevices({
            error: "CONNECTED BLUETOOTH ACCESS REQUIRES THE JARVIS ANDROID APP."
          });
          return;
        }

        try {
          const result = JSON.parse(
            AndroidApps.getBluetoothConnectedDevices()
          );
          renderConnectedDevices(result);
        } catch (error) {
          renderConnectedDevices({
            error: "CONNECTED BLUETOOTH DEVICES COULD NOT BE READ."
          });
          if (status) status.textContent = "BLUETOOTH ERROR";
        }

        return;
      }

      if (status) {
        if (action === "pair") {
          if (window.AndroidApps &&
              typeof AndroidApps.openApp === "function") {
            try {
              const opened = AndroidApps.openApp("Bluetooth settings");
              status.textContent = opened
                ? "OPENING ANDROID BLUETOOTH SETTINGS..."
                : "COULD NOT OPEN BLUETOOTH SETTINGS";
            } catch (error) {
              status.textContent = "BLUETOOTH SETTINGS UNAVAILABLE";
            }
          } else {
            status.textContent = "BLUETOOTH PAIRING AVAILABLE IN ANDROID APP";
          }
        } else {
          status.textContent =
            action === "scan" ? "WI-FI SCAN NOT CONNECTED YET" :
            action === "send-text" ? "TEXT READY — TV CONNECTION REQUIRED" :
            "CONTROL UI READY — NO DEVICE CONNECTED";
        }
      }
    }

    const appButton = event.target.closest("[data-holo-app]");
    if (appButton) {
      const status = $("holoConnectionStatus");
      if (status) status.textContent =
        appButton.dataset.holoApp.toUpperCase() +
        " — TV CONNECTION REQUIRED";
    }
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !holo.hidden) {
      if (current !== "home") goBack();
      else closeHoloRemote();
    }
  });

  const touchpad = $("holoTouchpad");
  const cursor = $("holoTvCursor");

  touchpad?.addEventListener("pointermove", event => {
    if (!cursor) return;
    const rect = touchpad.getBoundingClientRect();
    const x = Math.max(0, Math.min(100,
      ((event.clientX - rect.left) / rect.width) * 100));
    const y = Math.max(0, Math.min(100,
      ((event.clientY - rect.top) / rect.height) * 100));
    cursor.style.left = x + "%";
    cursor.style.top = y + "%";
  });

  showScreen("home", true);
})();
/* JARVIS 1000-DOT 3D PARTICLE SPHERE */
(() => {
  const canvas = document.getElementById("energyParticles");
  if (!canvas) return;
  const energyRing = document.getElementById("energyRing");
  energyRing?.addEventListener("click", event => {
    if (event.target.closest("button, a, input, textarea, select")) return;
    document.getElementById("mic")?.click();
  });
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const COUNT = 1000;
  const dots = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  let w = 280, h = 280, dpr = 1;
  let spread = 0;
  let lastTime = 0;

  for (let i = 0; i < COUNT; i++) {
    const y = 1 - 2 * (i + 0.5) / COUNT;
    const r = Math.sqrt(1 - y * y);
    const a = golden * i;
    const seed = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    const rand = seed - Math.floor(seed);
    dots.push({
      x: Math.cos(a) * r,
      y,
      z: Math.sin(a) * r,
      size: 0.65 + rand * 0.75,
      scatterX: 0,
      scatterY: 0,
      phase: rand * Math.PI * 2
    });
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (const dot of dots) {
      const seed = Math.sin(dot.phase * 91.7 + dot.x * 17.3) * 43758.5453;
      const a = (seed - Math.floor(seed)) * Math.PI * 2;
      const seed2 = Math.sin(dot.phase * 53.1 + dot.y * 29.1) * 24634.6345;
      const distance = 0.12 + (seed2 - Math.floor(seed2)) * 0.9;
      dot.scatterX = w / 2 + Math.cos(a) * w * distance * 0.72;
      dot.scatterY = h / 2 + Math.sin(a) * h * distance * 0.72;
    }
  }

  resize();
  window.addEventListener("resize", resize, { passive: true });
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(resize).observe(canvas);
  }

  function draw(time) {
    const dt = lastTime ? Math.min(40, time - lastTime) : 16;
    lastTime = time;

    const bursting = document.body.classList.contains("orb-burst");
    const target = bursting ? 1 : 0;
    spread += (target - spread) * (1 - Math.exp(-dt / 420));
    if (Math.abs(target - spread) < 0.001) spread = target;

    ctx.clearRect(0, 0, w, h);

    const t = time * 0.00012;
    const tilt = -0.2 + Math.sin(time * 0.0002) * 0.035;
    const radius = Math.min(w, h) * 0.43;
    const cx = w / 2, cy = h / 2;
    const cr = Math.cos(t), sr = Math.sin(t);
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    const speaking = canvas.classList.contains("jarvis-speaking");
    const voiceScale = speaking ? 1 + Math.sin(time * 0.0022) * 0.018 : 1;
    const activity = Math.max(
      speaking ? 0.25 : 0,
      window.jarvisVoiceLevel || 0
    );
    const projected = [];

    for (const dot of dots) {
      const x1 = dot.x * cr - dot.z * sr;
      const z1 = dot.x * sr + dot.z * cr;
      const y1 = dot.y * ct - z1 * st;
      const z2 = dot.y * st + z1 * ct;
      const perspective = 2.8 / (2.8 - z2 * 0.55);
      const breathe = Math.sin(time * 0.0007 + dot.phase) * 2.2 * activity;

      const sphereX = cx + x1 * (radius * voiceScale + breathe) * perspective;
      const sphereY = cy + y1 * (radius * voiceScale + breathe) * perspective;
      const x = sphereX + (dot.scatterX - sphereX) * spread;
      const y = sphereY + (dot.scatterY - sphereY) * spread;
      const depth = (z2 + 1) / 2;

      projected.push({
        x, y,
        depth,
        size: dot.size * (0.75 + depth * 0.5) * (1 + spread * 0.25)
      });
    }

    projected.sort((a, b) => a.depth - b.depth);

    for (const dot of projected) {
      ctx.beginPath();
      ctx.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${0.48 + dot.depth * 0.5})`;
      ctx.fill();
    }

    requestAnimationFrame(draw);
  }

  requestAnimationFrame(draw);
})(); 

/* JARVIS KEYBOARD CHAT TOGGLE */
(() => {
  const toggle = document.getElementById("keyboardToggle");
  const chat = document.querySelector(".chat-area");
  if (!toggle || !chat) return;

  toggle.addEventListener("click", () => {
    const isOpening = !chat.classList.contains("chat-open");

    chat.classList.toggle("chat-open", isOpening);
    document.body.classList.toggle("chat-session-open", isOpening);
    document.body.classList.remove("orb-burst");

    toggle.setAttribute("aria-expanded", String(isOpening));
    toggle.setAttribute("aria-label", isOpening ? "Close chat" : "Open chat");

    if (isOpening) {
      document.getElementById("prompt")?.focus();
    }
  });
})();


/* JARVIS THEME SELECTOR */
function applyJarvisTheme(theme) {
  const allowed = ["ash", "blue", "purple", "green"];
  const selected = allowed.includes(theme) ? theme : "ash";

  document.body.dataset.theme = selected;

  try {
    localStorage.setItem("jarvis-theme", selected);
  } catch (error) {}

  document.querySelectorAll(".theme-choice").forEach(button => {
    button.classList.toggle("active", button.dataset.theme === selected);
  });
}

document.querySelectorAll(".theme-choice").forEach(button => {
  button.addEventListener("click", () => {
    applyJarvisTheme(button.dataset.theme);
  });
});

$("closeThemes")?.addEventListener("click", () => {
  $("themesPanel").hidden = true;
});

try {
  applyJarvisTheme(localStorage.getItem("jarvis-theme") || "ash");
} catch (error) {
  applyJarvisTheme("ash");
}


/* Separate full-screen chat exit button */
document.getElementById("chatBackButton")?.addEventListener("click", () => {
  document.getElementById("keyboardToggle")?.click();
});


/* SETTINGS: COLLAPSIBLE SOUNDS SUBMENU */
(() => {
  const toggle = document.getElementById("settingsSoundsToggle");
  const panel = document.getElementById("settingsSoundsPanel");
  const arrow = document.getElementById("settingsSoundsArrow");

  if (!toggle || !panel) return;

  toggle.addEventListener("click", () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    themes.hidden = false;
    toggle.setAttribute("aria-expanded", String(opening));
    if (arrow) arrow.textContent = opening ? "▴" : "▾";
    playJarvisTechSound("tap");
  });
})();

// SETTINGS: COLLAPSIBLE THEMES SUBMENU
(() => {
  const toggle = document.getElementById("settingsThemesToggle");
  const panel = document.getElementById("settingsThemesPanel");
  const themes = document.getElementById("themesPanel");
  const arrow = document.getElementById("settingsThemesArrow");

  if (!toggle || !panel || !themes) return;

  themes.hidden = false;

  toggle.addEventListener("click", () => {
    const opening = panel.hidden;
    panel.hidden = !opening;
    toggle.setAttribute("aria-expanded", String(opening));
    if (arrow) arrow.textContent = opening ? "▴" : "▾";
    playJarvisTechSound("tap");
  });
})();

/* JARVIS CALCULATOR */
(() => {
  const overlay = $("calculatorOverlay");
  const display = $("calculatorDisplay");
  const expressionLine = $("calculatorExpression");
  const resultLine = $("calculatorResult");
  const close = $("calculatorClose");

  if (!overlay || !display || !expressionLine || !resultLine || !close) return;

  let expression = "";
  let finished = false;

  function calculate(value) {
    if (!value || !/^[0-9+\-*/%.() ]+$/.test(value)) return null;
    try {
      const result = Function('"use strict"; return (' + value + ')')();
      return Number.isFinite(result) ? Number(result.toFixed(10)) : null;
    } catch {
      return null;
    }
  }

  function update() {
    expressionLine.textContent = expression || "0";
    resultLine.textContent = "";

    if (expression && !/[+\-*/%.]$/.test(expression)) {
      const result = calculate(expression);
      if (result !== null) {
        resultLine.textContent = "= " + result;
      }
    }
  }

  function openCalculator() {
    expression = "";
    finished = false;
    update();
    overlay.hidden = false;
  }

  function closeCalculator() {
    overlay.hidden = true;
  }

  close.addEventListener("click", closeCalculator);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeCalculator();
  });

  overlay.querySelectorAll("[data-calc]").forEach(button => {
    button.addEventListener("click", () => {
      const type = button.dataset.calc;
      const value = button.dataset.value;

      if (type === "clear") {
        expression = "";
        finished = false;
      } else if (type === "delete") {
        expression = expression.slice(0, -1);
        finished = false;
      } else if (type === "number") {
        if (finished) expression = "";
        finished = false;
        expression += value;
      } else if (type === "operator") {
        finished = false;
        if (!expression && value !== "-") return;
        if (/[+\-*/%]$/.test(expression)) {
          expression = expression.slice(0, -1);
        }
        expression += value;
      } else if (type === "equals") {
        const result = calculate(expression);
        expression = result === null ? "Error" : String(result);
        finished = true;
      }

      update();
    });
  });

  const notesOverlay = $("notesOverlay");
  const notesClose = $("notesClose");

  if (notesOverlay && notesClose) {
    notesClose.addEventListener("click", () => {
      notesOverlay.hidden = true;
    });

    notesOverlay.addEventListener("click", event => {
      if (event.target === notesOverlay) notesOverlay.hidden = true;
    });
  }
  // JARVIS Gesture Control screen navigation
  const gestureOpen = $("gestureControlOpen");
  const gestureOverlay = $("gestureOverlay");
  const gestureClose = $("gestureClose");

  function closeGestureScreen() {
    if (gestureOverlay) gestureOverlay.hidden = true;
  }

  gestureOpen?.addEventListener("click", () => {
    if (gestureOverlay) gestureOverlay.hidden = false;
    $("toolsPanel").hidden = true;
    closeJarvisDrawer();
  });

  gestureClose?.addEventListener("click", closeGestureScreen);

  gestureOverlay?.addEventListener("click", event => {
    if (event.target === gestureOverlay) closeGestureScreen();
  });
  document.querySelectorAll('.tool-choice[data-tool="notes"]')
    .forEach(button => {
      button.addEventListener("click", () => {
        $("notesOverlay").hidden = false;
        closeJarvisDrawer();
        $("toolsPanel").hidden = true;
        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.remove("active");
        });
      });
    });

  const remindersOverlay = $("remindersOverlay");
  const remindersClose = $("remindersClose");

  if (remindersOverlay && remindersClose) {
    remindersClose.addEventListener("click", () => {
      remindersOverlay.hidden = true;
    });

    remindersOverlay.addEventListener("click", event => {
      if (event.target === remindersOverlay) {
        remindersOverlay.hidden = true;
      }
    });
  }

  document.querySelectorAll('.tool-choice[data-tool="reminders"]')
    .forEach(button => {
      button.addEventListener("click", () => {
        $("remindersOverlay").hidden = false;
        closeJarvisDrawer();
        $("toolsPanel").hidden = true;
        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.remove("active");
        });
      });
    });

  // JARVIS TRANSLATOR PANEL
  const translatorOverlay = $("translatorOverlay");
  const translatorClose = $("translatorClose");

  if (translatorOverlay && translatorClose) {
    translatorClose.addEventListener("click", () => {
      translatorOverlay.hidden = true;
    });

    translatorOverlay.addEventListener("click", event => {
      if (event.target === translatorOverlay) {
        translatorOverlay.hidden = true;
      }
    });
  }

  document.querySelectorAll('.tool-choice[data-tool="translator"]')
    .forEach(button => {
      button.addEventListener("click", () => {
        translatorOverlay.hidden = false;
        closeJarvisDrawer();
        $("toolsPanel").hidden = true;
        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.remove("active");
        });
      });
    });


  // JARVIS TRANSLATOR FUNCTIONALITY
  (() => {
    const el = id => document.getElementById(id);
    const overlay = el("translatorOverlay");
    const source = el("translatorSource");
    const target = el("translatorTarget");
    const input = el("translatorInput");
    const translateBtn = el("translatorTranslate");
    const status = el("translatorStatus");
    const result = el("translatorResult");
    const cameraBtn = el("translatorStartCamera");
    const photoBtn = el("translatorChooseImage");
    const upload = el("translatorImageUpload");
    const stage = el("translatorCameraStage");
    const video = el("translatorPreview");
    const captureBtn = el("translatorCapture");

    if (!overlay || !source || !target || !input || !translateBtn ||
        !status || !result || !cameraBtn || !photoBtn ||
        !upload || !stage || !video || !captureBtn) return;

    let stream = null;
    let busy = false;

    function setBusy(value, message) {
      busy = value;
      [translateBtn, cameraBtn, photoBtn, captureBtn]
        .forEach(button => button.disabled = value);
      status.textContent = message;
    }

    function stopCamera() {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
        stream = null;
      }
      video.srcObject = null;
      stage.hidden = true;
    }

    async function translateText(text) {
      const response = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          source: source.value,
          target: target.value
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.reply || "Translation failed.");
      return String(data.reply || "").trim();
    }

    translateBtn.addEventListener("click", async () => {
      const text = input.value.trim();
      if (!text) {
        status.textContent = "Enter some text first.";
        input.focus();
        return;
      }
      if (busy) return;

      setBusy(true, "TRANSLATING...");
      result.textContent = "JARVIS is translating...";
      try {
        result.textContent = await translateText(text) || "No translation returned.";
        status.textContent = "TRANSLATION COMPLETE";
      } catch (error) {
        result.textContent = error.message;
        status.textContent = "TRANSLATION FAILED";
      } finally {
        setBusy(false, status.textContent);
      }
    });

    async function processImage(image) {
      if (busy) return;
      setBusy(true, "READING TEXT FROM IMAGE...");
      result.textContent = "JARVIS is detecting visible text...";
      try {
        const response = await fetch("/api/vision", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            image,
            prompt: "Transcribe all clearly visible text exactly as written. Preserve original language, spelling, numbers, punctuation and line breaks. Do not translate, summarize or describe the image. Do not guess unclear words. If no readable text is visible, reply exactly: NO_TEXT_FOUND."
          })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.reply || "Could not read image text.");

        const detected = String(data.reply || "").trim();
        if (!detected || detected === "NO_TEXT_FOUND") {
          result.textContent = "No readable text found. Try a clearer photo.";
          status.textContent = "NO TEXT FOUND";
          return;
        }

        status.textContent = "TEXT FOUND — TRANSLATING...";
        const translated = await translateText(detected);
        result.textContent =
          "Detected text:\n" + detected +
          "\n\nTranslation:\n" + translated;
        status.textContent = "PHOTO TRANSLATION COMPLETE";
      } catch (error) {
        result.textContent = error.message || "Photo translation failed.";
        status.textContent = "PHOTO TRANSLATION FAILED";
      } finally {
        setBusy(false, status.textContent);
      }
    }

    photoBtn.addEventListener("click", () => {
      if (!busy) upload.click();
    });

    upload.addEventListener("change", async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        if (!file.type.startsWith("image/"))
          throw new Error("Please select an image.");
        if (file.size > 8 * 1024 * 1024)
          throw new Error("Choose an image smaller than 8 MB.");

        const image = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error("Could not read photo."));
          reader.readAsDataURL(file);
        });
        await processImage(image);
      } catch (error) {
        status.textContent = "PHOTO NOT READY";
        result.textContent = error.message;
      } finally {
        event.target.value = "";
      }
    });

    cameraBtn.addEventListener("click", async () => {
      if (busy || stream) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        status.textContent = "Camera access is unavailable.";
        return;
      }
      try {
        status.textContent = "OPENING CAMERA...";
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false
        });
        video.srcObject = stream;
        stage.hidden = false;
        await video.play();
        status.textContent = "CAMERA READY — POINT AT THE TEXT";
      } catch (error) {
        stopCamera();
        status.textContent = error.name === "NotAllowedError"
          ? "Camera permission denied. Allow camera access in Android settings."
          : "Could not open camera. Please try again.";
      }
    });

    captureBtn.addEventListener("click", async () => {
      if (busy) return;
      if (!video.videoWidth || !video.videoHeight) {
        status.textContent = "Wait for the camera preview.";
        return;
      }

      const canvas = document.createElement("canvas");
      const scale = Math.min(
        1, 1280 / Math.max(video.videoWidth, video.videoHeight)
      );
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext("2d");
      if (!context) {
        status.textContent = "Could not capture image.";
        return;
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      await processImage(canvas.toDataURL("image/jpeg", 0.82));
    });

    el("translatorClose")?.addEventListener("click", stopCamera);
    overlay.addEventListener("click", event => {
      if (event.target === overlay) stopCamera();
    });
  })();

  document.querySelectorAll('.tool-choice[data-tool="calculator"]')
    .forEach(button => {
      button.addEventListener("click", () => {
        openCalculator();
        closeJarvisDrawer();
        $("toolsPanel").hidden = true;
        document.querySelectorAll(".drawer-item").forEach(item => {
          item.classList.remove("active");
        });
      });
    });

  // JARVIS NOTES & TASKS LOGIC
  (() => {
    const noteInput = $("jarvisNoteInput");
    const saveNote = $("jarvisSaveNote");
    const notesList = $("jarvisNotesList");
    const taskInput = $("jarvisTaskInput");
    const addTask = $("jarvisAddTask");
    const tasksList = $("jarvisTasksList");

    if (!noteInput || !saveNote || !notesList || !taskInput || !addTask || !tasksList) return;

    const load = key => {
      try {
        const value = JSON.parse(localStorage.getItem(key) || "[]");
        return Array.isArray(value) ? value : [];
      } catch {
        return [];
      }
    };

    let notes = load("jarvis_notes_v1");
    let tasks = load("jarvis_tasks_v1");
    let editingNoteId = null;

    window.jarvisOpenNotes = () => {
      const overlay = $("notesOverlay");
      if (!overlay) return false;

      overlay.hidden = false;
      closeJarvisDrawer();

      const toolsPanel = $("toolsPanel");
      if (toolsPanel) toolsPanel.hidden = true;

      document.querySelectorAll(".drawer-item").forEach(item => {
        item.classList.remove("active");
      });

      return true;
    };

    const store = () => {
      localStorage.setItem("jarvis_notes_v1", JSON.stringify(notes));
      localStorage.setItem("jarvis_tasks_v1", JSON.stringify(tasks));
    };

    const makeButton = (label, action, className) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.className = className;
      button.addEventListener("click", action);
      return button;
    };

    const renderNotes = () => {
      notesList.replaceChildren();

      if (!notes.length) {
        const empty = document.createElement("p");
        empty.textContent = "No saved notes yet.";
        empty.className = "notes-empty";
        notesList.append(empty);
        return;
      }

      notes.forEach(note => {
        const card = document.createElement("article");
        card.className = "saved-note";

        const content = document.createElement("p");
        content.textContent = note.text;

        const actions = document.createElement("div");
        actions.className = "notes-item-actions";

        actions.append(
          makeButton("EDIT", () => {
            noteInput.value = note.text;
            editingNoteId = note.id;
            noteInput.focus();
            saveNote.textContent = "UPDATE NOTE";
          }, "notes-action"),
          makeButton("DELETE", () => {
            notes = notes.filter(item => item.id !== note.id);
            if (editingNoteId === note.id) {
              editingNoteId = null;
              noteInput.value = "";
              saveNote.textContent = "SAVE NOTE";
            }
            store();
            renderNotes();
          }, "notes-action")
        );

        card.append(content, actions);
        notesList.append(card);
      });
    };

    const renderTasks = () => {
      tasksList.replaceChildren();

      if (!tasks.length) {
        const empty = document.createElement("p");
        empty.textContent = "No tasks added yet.";
        empty.className = "notes-empty";
        tasksList.append(empty);
        return;
      }

      tasks.forEach(task => {
        const row = document.createElement("div");
        row.className = "saved-task";

        const label = document.createElement("label");
        label.className = task.done ? "task-done" : "";

        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = task.done;
        checkbox.addEventListener("change", () => {
          task.done = checkbox.checked;
          store();
          renderTasks();
        });

        const text = document.createElement("span");
        text.textContent = task.text;

        label.append(checkbox, text);

        row.append(
          label,
          makeButton("DELETE", () => {
            tasks = tasks.filter(item => item.id !== task.id);
            store();
            renderTasks();
          }, "notes-action")
        );

        tasksList.append(row);
      });
    };

    saveNote.addEventListener("click", () => {
      const text = noteInput.value.trim();
      if (!text) {
        noteInput.focus();
        return;
      }

      if (editingNoteId !== null) {
        const note = notes.find(item => item.id === editingNoteId);
        if (note) note.text = text;
      } else {
        notes.unshift({ id: Date.now(), text });
      }

      editingNoteId = null;
      noteInput.value = "";
      saveNote.textContent = "SAVE NOTE";
      store();
      renderNotes();
    });

    window.jarvisSaveVoiceNote = text => {
      const noteText = String(text || "").trim();
      if (!noteText) return false;

      noteInput.value = noteText;
      editingNoteId = null;
      saveNote.textContent = "SAVE NOTE";
      saveNote.click();

      return noteInput.value === "";
    };

    addTask.addEventListener("click", () => {
      const text = taskInput.value.trim();
      if (!text) {
        taskInput.focus();
        return;
      }

      tasks.unshift({ id: Date.now(), text, done: false });
      taskInput.value = "";
      store();
      renderTasks();
    });

    taskInput.addEventListener("keydown", event => {
      if (event.key === "Enter") addTask.click();
    });

    renderNotes();
    renderTasks();

    window.jarvisRefreshNotesTasks = () => {
      notes = load("jarvis_notes_v1");
      tasks = load("jarvis_tasks_v1");
      renderNotes();
      renderTasks();
    };
  })();

})();


/* JARVIS GLASS DIAL PAD */
(() => {
  const overlay = document.getElementById("dialpadOverlay");
  const display = document.getElementById("dialpadNumber");
  const close = document.getElementById("dialpadClose");
  const call = document.getElementById("dialpadCall");

  if (!overlay || !display || !close || !call) return;

  let number = "";

  function update() {
    display.textContent = number || "Enter number";
  }

  window.openJarvisDialPad = () => {
    number = "";
    update();
    overlay.hidden = false;
  };

  function closePad() {
    overlay.hidden = true;
  }

  close.addEventListener("click", closePad);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) closePad();
  });

  overlay.querySelectorAll("[data-dial]").forEach(button => {
    button.addEventListener("click", () => {
      const key = button.dataset.dial;

      if (key === "clear") number = "";
      else if (key === "delete") number = number.slice(0, -1);
      else if (number.length < 20) number += key;

      update();
    });
  });

  call.addEventListener("click", () => {
    if (!number) {
      display.textContent = "Enter a number first";
      return;
    }

    const confirmed = window.confirm(
      "Do you want JARVIS to call " + number + "?"
    );

    if (!confirmed) return;

    if (window.AndroidApps &&
        typeof window.AndroidApps.requestDirectCall === "function") {
      const accepted = window.AndroidApps.requestDirectCall(number);

      if (!accepted) {
        display.textContent = "Unable to start call";
      }
    } else {
      window.location.href = "tel:" + number;
    }
  });
})();


/* CHAT SPEECH MUTE BUTTON */
(() => { const b=document.getElementById("jarvisMuteButton"); if(!b)return; const draw=()=>{ b.innerHTML=jarvisMuted ? `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 6m0-6-5 6"/></svg>` : `<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>`; b.setAttribute("aria-label",jarvisMuted?"Unmute JARVIS":"Mute JARVIS"); b.title=jarvisMuted?"Unmute JARVIS":"Mute JARVIS"; }; draw(); b.addEventListener("click",()=>{ jarvisMuted=!jarvisMuted; localStorage.setItem("jarvisMuted",String(jarvisMuted)); draw(); if(jarvisMuted){ if(fishAudioPlayer){fishAudioPlayer.pause();fishAudioPlayer.currentTime=0;fishAudioPlayer=null;} window.speechSynthesis?.cancel(); fishAudioPending=false; $("mic")?.classList.remove("speaking"); document.getElementById("energyParticles")?.classList.remove("jarvis-speaking"); } }); })();



/* JARVIS BRAIN DUMP FRONTEND */
(() => {
  const $ = id => document.getElementById(id);

  const overlay = $("brainDumpOverlay");
  const input = $("brainDumpInput");
  const processBtn = $("brainDumpProcess");
  const refreshBtn = $("brainDumpRefresh");
  const closeBtn = $("brainDumpClose");
  const status = $("brainDumpStatus");
  const taskList = $("brainDumpTasks");

  if (!overlay || !input || !processBtn || !taskList) return;

  function setStatus(message) {
    status.textContent = message;
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = String(text);
    return element;
  }

  function importBrainDumpTask(task) {
    if (task.type !== "note" && task.type !== "todo") return false;

    const content = String(task.payload?.content || "").trim();
    if (!content) throw new Error("Task content is empty.");

    const importedKey = "jarvis_brain_dump_imported_v1";
    let imported = {};

    try {
      const saved = JSON.parse(localStorage.getItem(importedKey) || "{}");
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        imported = saved;
      }
    } catch {}

    const taskId = String(task.id);
    if (imported[taskId]) return false;

    const storageKey = task.type === "note"
      ? "jarvis_notes_v1"
      : "jarvis_tasks_v1";

    let entries = [];

    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      if (Array.isArray(saved)) entries = saved;
    } catch {}

    let newId = Date.now();
    while (entries.some(item => item && item.id === newId)) newId++;

    if (task.type === "note") {
      entries.unshift({ id: newId, text: content });
    } else {
      entries.unshift({ id: newId, text: content, done: false });
    }

    localStorage.setItem(storageKey, JSON.stringify(entries));

    imported[taskId] = true;
    localStorage.setItem(importedKey, JSON.stringify(imported));

    if (typeof window.jarvisRefreshNotesTasks === "function") {
      window.jarvisRefreshNotesTasks();
    }

    return true;
  }

  function renderTasks(tasks) {
    taskList.replaceChildren();

    if (!Array.isArray(tasks) || tasks.length === 0) {
      taskList.append(
        makeElement("p", "brain-dump-empty", "No saved tasks yet.")
      );
      return;
    }

    tasks.forEach(task => {
      const card = makeElement("article", "brain-dump-task");
      const heading = makeElement(
        "div",
        "brain-dump-task-heading",
        String(task.type || "task").toUpperCase()
      );

      const description = makeElement(
        "p",
        "brain-dump-task-description",
        task.description || "Untitled task"
      );

      const state = makeElement(
        "small",
        "brain-dump-task-state",
        "STATUS: " + String(task.status || "unknown").toUpperCase()
      );

      card.append(heading, description, state);

      if (task.type === "note" || task.type === "draft" || task.type === "todo") {
        card.append(
          makeElement("p", "brain-dump-task-detail", task.payload?.content || "")
        );
      } else if (task.type === "calculation") {
        card.append(
          makeElement("p", "brain-dump-task-detail",
            "Expression: " + (task.payload?.expression || "Unavailable"))
        );
      }

      if (task.result) {
        card.append(
          makeElement("p", "brain-dump-task-result", "Result: " + task.result)
        );
      }

      if (task.status === "pending") {
        const executeBtn = makeElement(
          "button",
          "brain-dump-execute",
          task.type === "draft" ? "MARK REVIEWED" :
          task.type === "note" ? "SAVE TO NOTES" :
          task.type === "todo" ? "ADD TO TASKS" : "CALCULATE"
        );

        executeBtn.type = "button";
        executeBtn.addEventListener("click", async () => {
          executeBtn.disabled = true;
          setStatus("JARVIS is processing task...");
          let imported = false;

          try {
            const response = await fetch(
              "/api/tasks/" + encodeURIComponent(task.id) + "/execute",
              { method: "POST" }
            );

            const data = await response.json();

            if (!response.ok || !data.success) {
              throw new Error(data.error || "Task could not be processed.");
            }

            imported = importBrainDumpTask(task);

            await loadTasks();

            if (imported) {
              setStatus(task.type === "note"
                ? "Note added to JARVIS Notes."
                : "To-do added to JARVIS Task Manager.");
            } else {
              setStatus("Task completed.");
            }
          } catch (error) {
            setStatus(error.message || "Unable to process task.");
            executeBtn.disabled = false;
          }
        });

        card.append(executeBtn);
      }

      taskList.append(card);
    });
  }

  async function loadTasks() {
    setStatus("Loading saved tasks...");

    try {
      const response = await fetch("/api/tasks", {
        cache: "no-store"
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Unable to load tasks.");
      }

      renderTasks(data.tasks);
      setStatus("Loaded " + data.tasks.length + " saved task(s).");
    } catch (error) {
      setStatus(error.message || "Could not connect to JARVIS.");
    }
  }

  async function processBrainDump() {
    const text = input.value.trim();

    if (!text) {
      setStatus("Enter something for JARVIS to organize.");
      input.focus();
      return;
    }

    processBtn.disabled = true;
    setStatus("JARVIS is organizing your input...");

    try {
      const response = await fetch("/api/tasks/brain-dump", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });

      const data = await response.json();

      if (!response.ok || !data.success) {
        throw new Error(data.error || "Brain Dump processing failed.");
      }

      setStatus(
        "JARVIS created " + data.count + " task(s). Review them below."
      );

      await loadTasks();
    } catch (error) {
      setStatus(error.message || "Brain Dump could not be processed.");
    } finally {
      processBtn.disabled = false;
    }
  }

  function openBrainDump() {
    overlay.hidden = false;
    $("toolsPanel").hidden = true;
    closeJarvisDrawer();

    document.querySelectorAll(".drawer-item").forEach(item => {
      item.classList.remove("active");
    });

    loadTasks();
  }

  function closeBrainDump() {
    overlay.hidden = true;
  }

  document.querySelectorAll('.tool-choice[data-tool="brain-dump"]')
    .forEach(button => {
      button.addEventListener("click", openBrainDump);
    });

  closeBtn?.addEventListener("click", closeBrainDump);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeBrainDump();
  });

  processBtn.addEventListener("click", processBrainDump);
  refreshBtn?.addEventListener("click", loadTasks);

  input.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      processBrainDump();
    }
  });
})();


/* JARVIS AGENT CENTER UI */


/* JARVIS AGENT CENTER UI */
(() => {
  const $agent = id => document.getElementById(id);
  const overlay = $agent("agentCenterOverlay");
  const openButton = document.querySelector('.tool-choice[data-tool="agent-center"]');
  const closeButton = $agent("agentCenterClose");
  const titleInput = $agent("agentTitle");
  const promptInput = $agent("agentPrompt");
  const createButton = $agent("agentCreate");
  const refreshButton = $agent("agentRefresh");
  const statusBox = $agent("agentCenterStatus");
  const taskList = $agent("agentTaskList");
  const detailsBox = $agent("agentTaskDetails");

  if (!overlay || !openButton || !closeButton || !createButton ||
      !refreshButton || !statusBox || !taskList || !detailsBox) {
    console.warn("JARVIS Agent Center: required UI elements missing.");
    return;
  }

  let active = false;
  let refreshTimer = null;
  let selectedTaskId = null;

  const setStatus = message => {
    statusBox.textContent = message || "";
  };

  const makeElement = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  async function api(path, options = {}) {
    const response = await fetch(path, {
      cache: "no-store",
      ...options,
      headers: {
        ...(options.headers || {}),
        ...(options.body ? { "Content-Type": "application/json" } : {})
      }
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
  }

  function openCenter() {
    overlay.hidden = false;
    $agent("toolsPanel").hidden = true;
    if (typeof closeJarvisDrawer === "function") closeJarvisDrawer();

    document.querySelectorAll(".drawer-item").forEach(item => {
      item.classList.remove("active");
    });

    active = true;
    loadTasks();
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => {
      if (active) loadTasks(true);
    }, 5000);
  }

  function closeCenter() {
    active = false;
    clearInterval(refreshTimer);
    refreshTimer = null;
    overlay.hidden = true;
  }

  async function loadTasks(silent = false) {
    try {
      const data = await api("/api/agents");
      const tasks = Array.isArray(data.tasks) ? data.tasks :
        Array.isArray(data.agents) ? data.agents : [];

      taskList.replaceChildren();

      if (!tasks.length) {
        taskList.append(makeElement("p", "agent-empty", "No agent tasks yet."));
        if (!silent) setStatus("Agent task list loaded.");
        return;
      }

      tasks.forEach(task => {
        const card = makeElement("div", "agent-task-card");
        const heading = makeElement("div", "agent-task-heading");
        const name = makeElement("strong", "", task.title || "Untitled task");
        const state = makeElement("span", `agent-task-state state-${task.status || "unknown"}`,
          String(task.status || "unknown").toUpperCase());

        heading.append(name, state);
        card.append(heading);

        const description = makeElement("p", "agent-task-description",
          task.prompt || task.description || "");
        card.append(description);

        const open = makeElement("button", "agent-task-open", "VIEW TASK");
        open.type = "button";
        open.addEventListener("click", () => showTask(task.id));
        card.append(open);
        taskList.append(card);
      });

      if (!silent) setStatus(`${tasks.length} saved agent task(s) loaded.`);
      if (selectedTaskId) showTask(selectedTaskId, true);
    } catch (error) {
      if (!silent) setStatus(`Unable to load tasks: ${error.message}`);
    }
  }

  async function showTask(id, silent = false) {
    if (!id) return;
    selectedTaskId = id;

    try {
      const data = await api(`/api/agents/${encodeURIComponent(id)}`);
      const task = data.task;
      if (!task) throw new Error("Task details were not returned.");

      detailsBox.replaceChildren();
      detailsBox.append(makeElement("h3", "agent-detail-title", task.title || "Agent task"));
      detailsBox.append(makeElement("p", "agent-detail-status",
        `STATUS: ${String(task.status || "unknown").toUpperCase()} · ATTEMPTS: ${task.attempts ?? 0}`));

      detailsBox.append(makeElement("h4", "", "RESULT"));
      detailsBox.append(makeElement("pre", "agent-result",
        task.result || task.error || "No result available yet."));

      if (Array.isArray(data.turns) && data.turns.length) {
        detailsBox.append(makeElement("h4", "", "CONVERSATION"));
        data.turns.forEach(turn => {
          const entry = makeElement("div", "agent-history-entry");
          entry.append(makeElement("strong", "", String(turn.role || "message").toUpperCase()));
          entry.append(makeElement("p", "", turn.content || ""));
          detailsBox.append(entry);
        });
      }

      if (Array.isArray(data.events) && data.events.length) {
        detailsBox.append(makeElement("h4", "", "EVENT HISTORY"));
        data.events.forEach(event => {
          detailsBox.append(makeElement("p", "agent-event",
            `${event.event || "event"} — ${event.detail || ""}`));
        });
      }

      if (["queued", "running"].includes(task.status)) {
        const cancel = makeElement("button", "agent-cancel", "CANCEL TASK");
        cancel.type = "button";
        cancel.addEventListener("click", async () => {
          if (!confirm("Cancel this agent task?")) return;
          try {
            await api(`/api/agents/${encodeURIComponent(id)}/cancel`, {
              method: "POST"
            });
            setStatus("Cancellation requested.");
            await showTask(id);
            await loadTasks(true);
          } catch (error) {
            setStatus(`Cancel failed: ${error.message}`);
          }
        });
        detailsBox.append(cancel);
      }

      if (!silent) setStatus("Task details loaded.");
    } catch (error) {
      if (!silent) setStatus(`Unable to open task: ${error.message}`);
    }
  }

  async function createTask() {
    const title = titleInput.value.trim();
    const prompt = promptInput.value.trim();

    if (!prompt) {
      setStatus("Enter a task description first.");
      promptInput.focus();
      return;
    }

    createButton.disabled = true;
    setStatus("Sending task to the local JARVIS agent...");

    try {
      const data = await api("/api/agents", {
        method: "POST",
        body: JSON.stringify({
          title: title || "JARVIS Agent Task",
          prompt
        })
      });

      titleInput.value = "";
      promptInput.value = "";
      setStatus("Task added to the agent queue.");
      await loadTasks(true);

      if (data.task && data.task.id) await showTask(data.task.id);
    } catch (error) {
      setStatus(`Could not create task: ${error.message}`);
    } finally {
      createButton.disabled = false;
    }
  }

  openButton.addEventListener("click", openCenter);
  closeButton.addEventListener("click", closeCenter);
  refreshButton.addEventListener("click", () => loadTasks());
  createButton.addEventListener("click", createTask);

  overlay.addEventListener("click", event => {
    if (event.target === overlay) closeCenter();
  });

  promptInput?.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      createTask();
    }
  });
})();



/* JARVIS ARC REACTOR — BLUE NEON AUDIO ENGINE */
(() => {
  const reactor = document.getElementById("arcReactor");
  const waveform = document.getElementById("arcWaveform");
  if (!reactor || !waveform || waveform.children.length) return;

  const bars = [];
  const count = 48;

  for (let i = 0; i < count; i++) {
    const bar = document.createElement("span");
    bar.style.setProperty("--angle", `${i * 360 / count}deg`);
    waveform.appendChild(bar);
    bars.push(bar);
  }

  function animateArc(time) {
    const mic = document.getElementById("mic");
    const canvas = document.getElementById("energyParticles");

    const speaking =
      !!mic?.classList.contains("speaking") ||
      !!canvas?.classList.contains("jarvis-speaking");

    const voice = Math.max(
      0,
      Math.min(1, Number(window.jarvisVoiceLevel) || 0)
    );

    const activity = Math.max(voice, speaking ? 0.22 : 0);

    for (let i = 0; i < bars.length; i++) {
      const wave1 = Math.sin(time * 0.004 + i * 0.48);
      const wave2 = Math.sin(time * 0.007 - i * 0.31);
      const wave3 = Math.sin(time * 0.002 + i * 0.15);

      const organic = Math.max(
        0,
        (wave1 * 0.45 + wave2 * 0.3 + wave3 * 0.25 + 1) / 2
      );

      const height = 4 + organic * 9 + activity * (18 + organic * 34);

      bars[i].style.height = `${height}px`;
      bars[i].style.setProperty(
        "--bar-opacity",
        String(0.35 + activity * 0.65)
      );
    }

    reactor.classList.toggle("arc-active", activity > 0.08);
    requestAnimationFrame(animateArc);
  }

  requestAnimationFrame(animateArc);
})();

/* JARVIS GLOBAL TECH INTERACTION V1 */
(() => {
  if (window.__jarvisTechInteractionV1) return;
  window.__jarvisTechInteractionV1 = true;

  /* Reuse existing sound engine and suppress duplicate sounds per click. */
  const originalTechSound = playJarvisTechSound;
  let lastSoundAt = 0;

  playJarvisTechSound = function(kind) {
    const now = performance.now();
    if (now - lastSoundAt < 105) return;
    lastSoundAt = now;
    return originalTechSound(kind);
  };

  /* Give every enabled button a visual response.
     Existing button sounds are deduplicated by the wrapper above. */
  document.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;

    button.classList.remove("jarvis-button-flash");
    void button.offsetWidth;
    button.classList.add("jarvis-button-flash");

    playJarvisTechSound("tap");
  });

  document.addEventListener("animationend", event => {
    if (event.target.matches("button.jarvis-button-flash")) {
      event.target.classList.remove("jarvis-button-flash");
    }
    if (event.target.classList.contains("jarvis-entering")) {
      event.target.classList.remove("jarvis-entering");
    }
  });

  /* Animate panels whenever they become visible. */
  const panelSelector = [
    ".jarvis-drawer",
    "#settingsPanel",
    "#toolsPanel",
    "#cameraBox",
    "#navigation",
    "#jarvisDashboard",
    "#smsCentreOverlay",
    ".holo-overlay",
    ".tool-overlay",
    ".drawer-subpanel"
  ].join(",");

  function animateVisiblePanels() {
    document.querySelectorAll(panelSelector).forEach(panel => {
      const drawer = panel.classList.contains("jarvis-drawer");
      const visible = drawer
        ? panel.classList.contains("open")
        : !panel.hidden && getComputedStyle(panel).display !== "none";

      if (!visible || panel.classList.contains("jarvis-entering")) return;

      panel.classList.remove("jarvis-entering");
      void panel.offsetWidth;
      panel.classList.add("jarvis-entering");
    });
  }

  /* Only watch visibility changes.
     Watching class changes caused entrance animations to restart repeatedly. */
  const panelObserver = new MutationObserver(() => {
    animateVisiblePanels();
  });

  panelObserver.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "style"]
  });
})();


/* JARVIS INLINE TOOLS + ASSIST */
(() => {
  const byId = id => document.getElementById(id);
  const toolsPanel = byId("toolsPanel");
  const toolsToggle = byId("jarvisToolsToggle");
  const assistToggle = byId("jarvisAssistToggle");
  const assistPanel = byId("jarvisAssistPanel");
  const selectedTools = byId("jarvisSelectedTools");
  const assistCurrent = byId("jarvisAssistCurrent");

  if (!toolsPanel || !toolsToggle || !assistToggle ||
      !assistPanel || !selectedTools) {
    console.warn("JARVIS inline tools: required elements missing.");
    return;
  }

  const modes = {
    normal: "",
    think: "Think carefully through the request. Check assumptions, reason step by step internally, and give a clear, accurate answer.",
    research: "Use your available local knowledge to investigate the topic. Organize important facts, distinguish certainty from uncertainty, and do not claim to have performed live web searches.",
    create: "Act as a creative assistant. Produce a polished, useful result that follows the user's requested style and format.",
    plan: "Act as a planning assistant. Break the goal into practical, ordered steps, identify dependencies, and keep the plan realistic.",
    learn: "Act as a patient tutor. Explain the topic clearly in small steps, define unfamiliar terms, and use a helpful example."
  };

  const labels = {
    normal: "Normal",
    think: "Think",
    research: "Research",
    create: "Create",
    plan: "Plan",
    learn: "Learn"
  };

  let selectedMode = "normal";
  let launchingTool = false;
  const selected = new Map();

  function sound(kind = "tap") {
    try { window.playJarvisTechSound?.(kind); } catch (_) {}
  }

  function closeMenus() {
    toolsPanel.hidden = true;
    assistPanel.hidden = true;
    toolsToggle.setAttribute("aria-expanded", "false");
    assistToggle.setAttribute("aria-expanded", "false");
  }

  toolsToggle.addEventListener("click", () => {
    const opening = toolsPanel.hidden;
    closeMenus();
    toolsPanel.hidden = !opening;
    toolsToggle.setAttribute("aria-expanded", String(opening));
    sound(opening ? "open" : "close");
  });

  assistToggle.addEventListener("click", () => {
    const opening = assistPanel.hidden;
    closeMenus();
    assistPanel.hidden = !opening;
    assistToggle.setAttribute("aria-expanded", String(opening));
    sound(opening ? "open" : "close");
  });

  assistPanel.addEventListener("click", event => {
    const button = event.target.closest("[data-assist]");
    if (!button) return;

    selectedMode = button.dataset.assist;
    window.jarvisAssistInstruction = modes[selectedMode];
    assistCurrent.textContent = labels[selectedMode];

    assistPanel.querySelectorAll("[data-assist]").forEach(item => {
      item.classList.toggle("active", item === button);
    });

    closeMenus();
    sound("tap");
  });

  function renderSelected() {
    selectedTools.replaceChildren();

    selected.forEach((button, key) => {
      const chip = document.createElement("div");
      chip.className = "jarvis-tool-chip";

      const open = document.createElement("button");
      open.type = "button";
      open.className = "jarvis-tool-chip-open";
      open.textContent = button.textContent.trim();
      open.addEventListener("click", () => {
        launchingTool = true;
        try {
          button.click();
        } finally {
          launchingTool = false;
        }
        sound("launch");
      });

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "jarvis-tool-chip-remove";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Remove " + button.textContent.trim());
      remove.addEventListener("click", () => {
        selected.delete(key);
        renderSelected();
        sound("tap");
      });

      chip.append(open, remove);
      selectedTools.appendChild(chip);
    });
  }

  // Capture selection before existing handlers. Opening a chip still
  // invokes the original tool handler without replacing it.
  toolsPanel.addEventListener("click", event => {
    const button = event.target.closest(".tool-choice[data-tool]");
    if (!button || launchingTool || window.jarvisLaunchingTool) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    const key = button.dataset.tool;
    selected.set(key, button);
    renderSelected();

    // Open the original tool immediately after selecting it.
    // The guard prevents this synthetic click from being intercepted again.
    launchingTool = true;
    try {
      button.click();
    } finally {
      launchingTool = false;
    }

    closeMenus();
    sound("launch");
  }, true);

  window.jarvisAssistInstruction = "";
})();
