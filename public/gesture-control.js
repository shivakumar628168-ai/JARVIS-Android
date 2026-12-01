// J.A.R.V.I.S. 3.5 — Front Camera Hand Tracking
(() => {
  const $ = id => document.getElementById(id);

  const master = $("gestureMasterToggle");
  const voice = $("gestureVoiceToggle");
  const hand = $("gestureHandToggle");
  const status = $("gestureScreenStatus");
  const cameraStatus = $("gestureCameraStatus");
  const preview = $("gestureCameraPreview");
  const label = $("gestureDetectionLabel");
  const stopButton = $("gestureStop");

  if (!master || !hand || !preview) {
    console.error("JARVIS Gesture Control elements missing.");
    return;
  }

  let trackingIndicator = $("gestureTrackingIndicator");
  if (!trackingIndicator) {
    trackingIndicator = document.createElement("div");
    trackingIndicator.id = "gestureTrackingIndicator";
    trackingIndicator.setAttribute("aria-hidden", "true");
    document.body.appendChild(trackingIndicator);
  }

  let stream = null;
  let detector = null;
  let loading = null;
  let active = false;
  let frame = 0;
  let requestId = 0;
  let lastVideoTime = -1;

  async function loadDetector() {
    if (detector) return detector;

    if (!loading) {
      loading = (async () => {
        const { FilesetResolver, HandLandmarker } =
          await import("/vision/vision_bundle.mjs");

        const vision = await FilesetResolver.forVisionTasks("/vision/wasm");

        return HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: "/vision/hand_landmarker.task",
            delegate: "CPU"
          },
          runningMode: "VIDEO",
          numHands: 1,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5
        });
      })();
    }

    try {
      detector = await loading;
      return detector;
    } catch (error) {
      loading = null;
      throw error;
    }
  }

  function stopCamera() {
    active = false;
    setTrackingIndicator("off");
    cancelAnimationFrame(frame);
    frame = 0;

    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }

    preview.pause();
    preview.srcObject = null;
    lastVideoTime = -1;
    if (typeof airCursor !== "undefined") airCursor.style.opacity = "0";
    if (typeof clearDrawerSelection === "function") clearDrawerSelection();
    lastIndexPoint = null;
    cursorX = cursorY = null;
    pokeArmed = true;
    pokeCount = 0;

    if (cameraStatus) cameraStatus.textContent = "CAMERA OFF";
    if (label) label.textContent = "HAND TRACKING OFF";
  }



  // J.A.R.V.I.S. 3.5 — Free-moving Air Cursor
  let selectedButton = null;
  let lastIndexPoint = null;
  let cursorX = null;
  let cursorY = null;

  let pokeArmed = true;
  let pokeReturnZ = 0;
  let pokeCount = 0;
  let lastPokeAt = 0;
  let activationCooldownUntil = 0;

  const cursorSmoothness = 0.55;
  const pokeDepthThreshold = 0.006;
  const doublePokeWindowMs = 1000;

  const airCursor = document.createElement("div");
  airCursor.id = "jarvisAirCursor";
  airCursor.setAttribute("aria-hidden", "true");
  document.body.appendChild(airCursor);

  function setTrackingIndicator(state) {
    trackingIndicator.classList.toggle("active", state === "active");
    trackingIndicator.classList.remove("paused");
  }

  function classifyGesture(points) {
    if (!points || points.length < 21) return "UNKNOWN";
    return points[8].y < points[6].y - 0.025 ? "INDEX" : "OTHER";
  }

  function getDrawerButtons() {
    return Array.from(document.querySelectorAll("button, [role='button']"))
      .filter(button => {
        if (
          button.disabled ||
          button.getAttribute("aria-disabled") === "true" ||
          ["gestureMasterToggle", "gestureVoiceToggle",
           "gestureHandToggle", "gestureStop"].includes(button.id)
        ) return false;

        let node = button;
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (
            node.hidden ||
            node.getAttribute("aria-hidden") === "true" ||
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) < 0.05
          ) return false;
          node = node.parentElement;
        }

        const r = button.getBoundingClientRect();
        return r.width > 0 && r.height > 0 &&
          r.bottom > 0 && r.right > 0 &&
          r.top < innerHeight && r.left < innerWidth;
      });
  }

  function clearDrawerSelection() {
    document.querySelectorAll(".gesture-selected").forEach(button =>
      button.classList.remove("gesture-selected")
    );
    selectedButton = null;
  }

  function selectButton(button) {
    if (selectedButton === button) return;
    clearDrawerSelection();
    selectedButton = button;

    if (button) {
      button.classList.add("gesture-selected");
      if (label) {
        label.textContent = "TARGET: " +
          button.textContent.trim().replace(/\s+/g, " ").slice(0, 40);
      }
    } else if (label) {
      label.textContent = "AIR CURSOR ACTIVE";
    }
  }

  function updateCursorTarget(x, y) {
    const element = document.elementFromPoint(x, y);
    const button = element?.closest?.("button, [role='button']");

    if (button && getDrawerButtons().includes(button)) {
      selectButton(button);
    } else {
      selectButton(null);
    }
  }

  function activateDrawerSelection() {
    if (!selectedButton || !getDrawerButtons().includes(selectedButton)) {
      if (label) label.textContent = "MOVE CURSOR OVER A BUTTON";
      return;
    }

    const button = selectedButton;

    if (!button.isConnected || button.disabled) {
      clearDrawerSelection();
      if (label) label.textContent = "BUTTON UNAVAILABLE";
      return;
    }

    button.click();
    if (selectedButton === button) {
      button.classList.remove("gesture-selected");
      selectedButton = null;
    }
  }

  function handleGestureFrame(points, now) {
    if (!points || points.length < 21) return;

    const tip = points[8];

    // Map the complete camera area to the complete screen.
    const targetX = Math.max(0, Math.min(innerWidth - 1, (1 - tip.x) * (innerWidth - 1)));
    const targetY = Math.max(0, Math.min(innerHeight - 1, tip.y * (innerHeight - 1)));

    if (cursorX === null || cursorY === null) {
      cursorX = targetX;
      cursorY = targetY;
    } else {
      cursorX += (targetX - cursorX) * cursorSmoothness;
      cursorY += (targetY - cursorY) * cursorSmoothness;
    }

    airCursor.style.left = cursorX + "px";
    airCursor.style.top = cursorY + "px";
    airCursor.style.opacity = "1";

    updateCursorTarget(cursorX, cursorY);

    // Only an extended index finger can activate a button.
    if (classifyGesture(points) !== "INDEX") {
      lastIndexPoint = null;
      pokeArmed = true;
      return;
    }

    const current = { x: tip.x, y: tip.y, z: tip.z };

    if (lastIndexPoint && Number.isFinite(current.z)) {
      const depthChange = current.z - lastIndexPoint.z;

      if (pokeArmed && depthChange < -pokeDepthThreshold) {
        pokeArmed = false;
        pokeReturnZ = current.z + 0.003;

        pokeCount = now - lastPokeAt <= doublePokeWindowMs
          ? pokeCount + 1 : 1;

        lastPokeAt = now;

        if (pokeCount >= 2 && now >= activationCooldownUntil) {
          pokeCount = 0;
          activationCooldownUntil = now + 650;
          activateDrawerSelection();
        }
      }

      if (!pokeArmed && current.z > pokeReturnZ) {
        pokeArmed = true;
      }
    }

    lastIndexPoint = current;
  }

  function trackFrame() {
    if (!active || !detector) return;

    if (
      preview.readyState >= 2 &&
      preview.currentTime !== lastVideoTime
    ) {
      lastVideoTime = preview.currentTime;

      try {
        const result = detector.detectForVideo(
          preview,
          performance.now()
        );

        const found = result.landmarks?.length > 0;
        const now = performance.now();

        if (found) {
          handleGestureFrame(result.landmarks[0], now);
        } else {
          lastIndexPoint = null;
          if (label) {
            label.textContent = "NO HAND DETECTED";
          }
        }

        if (status) {
          status.textContent = found
            ? "HAND TRACKING ACTIVE"
            : "SEARCHING FOR HAND";
        }
      } catch (error) {
        console.error("Hand detection error:", error);
      }
    }

    frame = requestAnimationFrame(trackFrame);
  }

  async function startCamera() {
    const id = ++requestId;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera unavailable. Check browser permissions.");
    }

    cameraStatus.textContent = "REQUESTING CAMERA";

    const newStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "user" },
        width: { ideal: 640 },
        height: { ideal: 480 }
      }
    });

    if (
      id !== requestId ||
      !master.checked ||
      !hand.checked
    ) {
      newStream.getTracks().forEach(track => track.stop());
      return;
    }

    stream = newStream;
    preview.srcObject = stream;
    await preview.play();

    if (id !== requestId) {
      stopCamera();
      return;
    }

    cameraStatus.textContent = "CAMERA ON";
    label.textContent = "LOADING HAND TRACKER";

    const model = await loadDetector();

    if (
      id !== requestId ||
      !master.checked ||
      !hand.checked
    ) {
      stopCamera();
      return;
    }

    detector = model;
    active = true;
    setTrackingIndicator("active");
    trackFrame();
  }

  async function update() {
    const enabled = master.checked && hand.checked;

    if (!enabled) {
      ++requestId;
      stopCamera();

      if (status) {
        status.textContent = !master.checked
          ? "SYSTEM STANDBY"
          : master.checked && voice.checked
            ? "VOICE MODE SELECTED"
            : "SYSTEM READY";
      }
      return;
    }

    if (active || stream) return;

    status.textContent = "STARTING HAND TRACKING";

    try {
      await startCamera();
    } catch (error) {
      console.error("Gesture startup error:", error);
      ++requestId;
      stopCamera();

      cameraStatus.textContent = "CAMERA ERROR";
      label.textContent = "CAMERA OR MODEL ERROR";
      status.textContent = "HAND TRACKING UNAVAILABLE";
    }
  }

  master.addEventListener("change", update);
  hand.addEventListener("change", update);
  voice?.addEventListener("change", update);

  stopButton?.addEventListener("click", () => {
    master.checked = false;
    hand.checked = false;
    if (voice) voice.checked = false;

    ++requestId;
    stopCamera();
    status.textContent = "SYSTEM STANDBY";
  });

  window.addEventListener("pagehide", stopCamera);

  console.log("JARVIS front-camera hand controller loaded.");
})();
