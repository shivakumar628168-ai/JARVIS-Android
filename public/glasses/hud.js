const $ = id => document.getElementById(id);

function updateClock() {
  const now = new Date();

  $("clock").textContent = now.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  $("date").textContent = now.toLocaleDateString("en-IN", {
    weekday: "long",
    day: "2-digit",
    month: "short",
    year: "numeric"
  }).toUpperCase();
}

updateClock();
setInterval(updateClock, 1000);

$("connection").textContent =
  navigator.onLine ? "ONLINE" : "OFFLINE";

window.addEventListener("online", () => {
  $("connection").textContent = "ONLINE";
});

window.addEventListener("offline", () => {
  $("connection").textContent = "OFFLINE";
});

if (navigator.getBattery) {
  navigator.getBattery().then(battery => {
    function updateBattery() {
      $("battery").textContent =
        Math.round(battery.level * 100) + "%";
    }

    updateBattery();
    battery.addEventListener("levelchange", updateBattery);
  }).catch(() => {
    $("battery").textContent = "UNAVAILABLE";
  });
} else {
  $("battery").textContent = "UNAVAILABLE";
}

$("mirrorBtn").addEventListener("click", () => {
  const active = $("hud").classList.toggle("mirrored");
  $("mirrorBtn").textContent =
    active ? "MIRROR: ON" : "MIRROR: OFF";
});

$("demoBtn").addEventListener("click", () => {
  $("message").textContent =
    "HUD communication test successful. JARVIS is ready.";
  $("aiStatus").textContent = "HUD READY";
});

$("fullscreenBtn").addEventListener("click", async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    $("message").textContent =
      "Fullscreen is unavailable in this browser.";
  }
});
