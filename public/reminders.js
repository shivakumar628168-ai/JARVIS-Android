(() => {
  const KEY = "jarvis_schedules_v1";
  const panel = document.getElementById("remindersOverlay");
  const list = document.getElementById("scheduleList");
  const typeInput = document.getElementById("scheduleType");
  const dateInput = document.getElementById("scheduleTime");
  const taskInput = document.getElementById("scheduleTask");

  if (!panel || !list || typeof sendMessage !== "function") return;

  let items = [];
  try {
    items = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(items)) items = [];
  } catch {
    items = [];
  }

  function save() {
    localStorage.setItem(KEY, JSON.stringify(items));
    render();
  }

  function render() {
    list.replaceChildren();

    if (!items.length) {
      list.textContent = "No alarms or reminders yet.";
      return;
    }

    items.forEach((item, index) => {
      const row = document.createElement("div");
      row.className = "schedule-item";

      const info = document.createElement("div");
      const heading = document.createElement("b");
      heading.textContent =
        (item.kind === "alarm" ? "⏰ ALARM: " : "🔔 REMINDER: ") + item.task;

      const time = document.createElement("small");
      time.textContent = new Date(item.due).toLocaleString() +
        (item.done ? " · COMPLETED" : "");

      info.append(heading, time);

      const cancel = document.createElement("button");
      cancel.textContent = item.done ? "DELETE" : "CANCEL";
      cancel.onclick = () => {
        items = items.filter(x => x.id !== item.id);
        save();
      };

      row.append(info, cancel);
      list.appendChild(row);
    });
  }

  function add(kind, task, due) {
    if (!Number.isFinite(due) || due <= Date.now()) return false;

    items.push({
      id: Date.now() + Math.random(),
      kind,
      task: task || (kind === "alarm" ? "Alarm" : "Reminder"),
      due,
      done: false
    });

    save();
    return true;
  }

  function fire(item) {
    const message =
      (item.kind === "alarm" ? "Alarm!" : "Reminder!") +
      " " + item.task;

    if ("Notification" in window &&
        Notification.permission === "granted") {
      new Notification("JARVIS", { body: message });
    }

    if (typeof speak === "function") speak(message);
    else alert(message);
  }

  function parseCommand(raw) {
    const msg = raw.toLowerCase().trim();

    if (/show (my )?(alarms|reminders|schedules)|list (my )?(alarms|reminders)/.test(msg)) {
      return items.length
        ? "You have " + items.filter(x => !x.done).length +
          " active schedules. Check the Alarms and Reminders panel."
        : "You don't have any scheduled alarms or reminders.";
    }

    if (/cancel all (alarms|reminders)|delete all (alarms|reminders)/.test(msg)) {
      const kind = msg.includes("alarm") ? "alarm" : "reminder";
      items = items.filter(x => x.kind !== kind);
      save();
      return "All " + kind + "s have been cancelled.";
    }

    if (!/\b(alarm|remind|reminder)\b/.test(msg)) return null;

    const kind = /\balarm\b/.test(msg) ? "alarm" : "reminder";
    let due = 0;
    let task = kind === "alarm" ? "Alarm" : "Reminder";

    const relative = msg.match(/\bin\s+(\d+)\s+(minute|minutes|min|hour|hours)\b/);

    if (relative) {
      const amount = Number(relative[1]);
      const unit = relative[2].startsWith("hour") ? 3600000 : 60000;
      due = Date.now() + amount * unit;

      if (kind === "reminder") {
        const match = raw.match(/\bto\s+(.+?)(?:\s+in\s+\d+\s+(?:minutes?|mins?|hours?))?$/i);
        if (match) task = match[1].trim();
      }
    } else {
      const time = msg.match(/\b(?:at|for)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);

      if (!time) return "Please tell me a time. For example, set an alarm for 6 AM.";

      let hour = Number(time[1]);
      const minute = Number(time[2] || 0);
      const meridiem = time[3];

      if (minute > 59 || hour > 23 || hour < 0) {
        return "That time is not valid. Please try again.";
      }

      if (meridiem) {
        if (hour < 1 || hour > 12) return "Please check that time.";
        hour = hour % 12 + (meridiem === "pm" ? 12 : 0);
      } else if (hour <= 12) {
        return "Please include AM or PM so I set the correct time.";
      }

      const target = new Date();
      target.setHours(hour, minute, 0, 0);

      if (/\btomorrow\b/.test(msg)) {
        target.setDate(target.getDate() + 1);
      } else if (target.getTime() <= Date.now()) {
        target.setDate(target.getDate() + 1);
      }

      due = target.getTime();

      if (kind === "reminder") {
        const match = raw.match(/\bremind me to\s+(.+?)\s+(?:at|for)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?/i);
        if (match) task = match[1].trim();
        else task = "Your reminder";
      }
    }

    if (!add(kind, task, due)) {
      return "I couldn't create that schedule. Please try again.";
    }

    return (kind === "alarm" ? "Alarm" : "Reminder") +
      " saved for " + new Date(due).toLocaleString() + ".";
  }

  const originalSendMessage = sendMessage;

  sendMessage = async function(text) {
    const response = parseCommand(text);

    if (response !== null) {
      const clean = text.trim();
      if (!clean) return;

      addMessage(clean, "user");
      document.getElementById("prompt").value = "";
      addMessage(response, "jarvis");
      speak(response, typeof resumeWakeListening === "function"
        ? resumeWakeListening : undefined);
      return;
    }

    return originalSendMessage(text);
  };

  document.getElementById("scheduleAdd").addEventListener("click", () => {
    const task = taskInput.value.trim();
    const due = new Date(dateInput.value).getTime();

    if (!task || !dateInput.value || !Number.isFinite(due)) {
      alert("Enter a description and date/time.");
      return;
    }

    if (!add(typeInput.value, task, due)) {
      alert("Choose a future date and time.");
      return;
    }

    taskInput.value = "";
  });

  setInterval(() => {
    const now = Date.now();
    const dueItems = items.filter(x => !x.done && x.due <= now);

    dueItems.forEach(item => {
      item.done = true;
      fire(item);
    });

    if (dueItems.length) save();
  }, 1000);

  render();
})();
