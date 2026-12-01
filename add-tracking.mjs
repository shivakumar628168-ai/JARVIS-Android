import fs from "node:fs";

const file = "public/app.js";
let s = fs.readFileSync(file, "utf8");

if (s.includes("async function loadObjectDetector()")) {
  console.log("Tracking code already exists. No changes made.");
  process.exit(0);
}

const marker = "let cameraStream = null;";
if (!s.includes(marker)) throw new Error("Camera insertion point missing.");

const code = String.raw`let cameraStream = null;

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
}`;

s = s.replace(marker, code);

const oldOpen = `    if (cameraStream) {
      cameraBox.hidden = false;
      playJarvisTechSound("open");
      return;
    }`;

const newOpen = `    if (cameraStream) {
      cameraBox.hidden = false;
      visualAnalysisHud.hidden = false;
      visualHudStatus.textContent = "SEARCHING";
      playJarvisTechSound("open");
      startObjectTracking();
      return;
    }`;

if (!s.includes(oldOpen)) throw new Error("Camera reopen block missing.");
s = s.replace(oldOpen, newOpen);

const oldReady = `    cameraPreview.srcObject = cameraStream;
    cameraBox.hidden = false;
    playJarvisTechSound("open");
    setActivity("CAMERA READY");`;

const newReady = `    cameraPreview.srcObject = cameraStream;
    cameraBox.hidden = false;
    visualAnalysisHud.hidden = false;
    visualHudStatus.textContent = "SEARCHING";
    playJarvisTechSound("open");
    setActivity("CAMERA READY");
    startObjectTracking();`;

if (!s.includes(oldReady)) throw new Error("Camera ready block missing.");
s = s.replace(oldReady, newReady);

const closeMarker = '$("closeCamera").addEventListener("click", () => {';
if (!s.includes(closeMarker)) throw new Error("Camera close handler missing.");
s = s.replace(closeMarker, closeMarker + "\n  stopObjectTracking();");

fs.writeFileSync(file, s);
console.log("Live object tracking added successfully.");
