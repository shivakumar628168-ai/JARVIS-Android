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
    pinchWasActive = false;
    if (dragTarget) dragTarget.classList.remove("air-dragging");
    dragTarget = null;
    dragActive = false;
    pinchStartedAt = 0;
    previousScrollY = null;
    cursorX = cursorY = null;
    if (arTrackingState) arTrackingState.textContent = "CAMERA STANDBY";
    if (arReadout) arReadout.textContent = "WAITING FOR HAND";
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

  const cursorSmoothness = 0.90;
  const pokeDepthThreshold = 0.006;
  const doublePokeWindowMs = 1000;

  const airCursor = document.createElement("div");
  airCursor.id = "jarvisAirCursor";
  airCursor.setAttribute("aria-hidden", "true");
  document.body.appendChild(airCursor);

  const screenModeButton = $("airTouchScreenMode");
  const arModeButton = $("airTouchArMode");
  const arHud = $("airTouchArHud");
  const arExitButton = $("airTouchArExit");
  const arReadout = $("airArGestureReadout");
  const arTrackingState = $("airArTrackingState");
  let airTouchMode = "screen";
  let pinchWasActive = false;
  let pinchStableFrames = 0;
  let previousScrollY = null;
  let lastScrollAt = 0;
  let gestureScrollEnabled = true;
  let dragTarget = null;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let pinchStartedAt = 0;
  let dragActive = false;
  const dragHoldMs = 350;

  function setAirTouchMode(mode) {
    airTouchMode = mode === "ar" ? "ar" : "screen";
    const isAR = airTouchMode === "ar";
    document.body.classList.toggle("air-touch-ar", isAR);
    if (arHud) arHud.hidden = !isAR;
    screenModeButton?.classList.toggle("active", !isAR);
    arModeButton?.classList.toggle("active", isAR);
    screenModeButton?.setAttribute("aria-pressed", String(!isAR));
    arModeButton?.setAttribute("aria-pressed", String(isAR));
    if (status) status.textContent = isAR ? "FULL-SCREEN AR MODE" : "SCREEN + AIR GESTURES";
    pinchWasActive = false;
  }

  screenModeButton?.addEventListener("click", () => setAirTouchMode("screen"));
  arModeButton?.addEventListener("click", () => {
    setAirTouchMode("ar");
    master.checked = true;
    hand.checked = true;
    update();
  });
  arExitButton?.addEventListener("click", () => setAirTouchMode("screen"));


  function setTrackingIndicator(state) {
    trackingIndicator.classList.toggle("active", state === "active");
    trackingIndicator.classList.remove("paused");
  }

  function classifyGesture(points) {
    if (!points || points.length < 21) return "UNKNOWN";
    const fingers = [
      points[8].y < points[6].y - 0.025,
      points[12].y < points[10].y - 0.025,
      points[16].y < points[14].y - 0.025,
      points[20].y < points[18].y - 0.025
    ];
    return fingers.every(Boolean) ? "OPEN_PALM" :
      fingers[0] && !fingers[1] && !fingers[2] && !fingers[3] ? "INDEX" : "OTHER";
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

    // Pinch with thumb and index finger.
    const thumb = points[4];
    const pinchDistance = Math.hypot(tip.x - thumb.x, tip.y - thumb.y);
    const pinchDetected = pinchDistance < 0.070;
    pinchStableFrames = pinchDetected ? pinchStableFrames + 1 : 0;
    const pinchActive = pinchStableFrames >= 2;

    if (pinchActive && !pinchWasActive && now >= activationCooldownUntil) {
      activationCooldownUntil = now + 400;
      pinchStartedAt = now;

      const draggable = airTouchMode === "ar"
        ? document.elementFromPoint(cursorX, cursorY)?.closest?.("[data-air-draggable='true']")
        : null;

      if (draggable) {
        dragTarget = draggable;
        dragOffsetX = cursorX;
        dragOffsetY = cursorY;
        dragActive = false;
      } else {
        dragTarget = null;
        dragActive = false;
        activateDrawerSelection();
      }

      if (arReadout) {
        arReadout.textContent = draggable
          ? "HOLD PINCH TO MOVE PANEL"
          : selectedButton
            ? "SELECTED: " + selectedButton.textContent.trim().slice(0, 32)
            : "PINCH DETECTED";
      }
    }

    if (pinchActive && dragTarget) {
      if (!dragActive && now - pinchStartedAt >= dragHoldMs) {
        dragActive = true;
        dragTarget.classList.add("air-dragging");
        if (arReadout) arReadout.textContent = "PANEL DRAG ACTIVE";
      }

      if (dragActive) {
        dragTarget.style.setProperty("--air-drag-x", (cursorX - dragOffsetX) + "px");
        dragTarget.style.setProperty("--air-drag-y", (cursorY - dragOffsetY) + "px");
      }
    }

    if (!pinchActive && pinchWasActive) {
      if (dragTarget) dragTarget.classList.remove("air-dragging");
      dragTarget = null;
      dragActive = false;
      pinchStartedAt = 0;
    }

    if (classifyGesture(points) === "OPEN_PALM" && !pinchActive && gestureScrollEnabled) {
      const palmY = (points[8].y + points[12].y + points[16].y + points[20].y) / 4;
      if (previousScrollY !== null) {
        const deltaY = palmY - previousScrollY;
        if (Math.abs(deltaY) > 0.008 && now - lastScrollAt > 45) {
          window.scrollBy(0, deltaY * innerHeight * 1.5);
          lastScrollAt = now;
          if (arReadout) arReadout.textContent = "AIR SCROLL ACTIVE";
        }
      }
      previousScrollY = palmY;
    } else {
      previousScrollY = null;
    }

    pinchWasActive = pinchActive;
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

        if (arTrackingState) {
          arTrackingState.textContent = found ? "HAND TRACKING ACTIVE" : "SEARCHING FOR HAND";
        }

        if (found) {
          handleGestureFrame(result.landmarks[0], now);
        } else {
          lastIndexPoint = null;
          pinchWasActive = false;
          if (label) {
            label.textContent = "NO HAND DETECTED";
          }
          if (arReadout) arReadout.textContent = "WAITING FOR HAND";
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
        width: { ideal: 480 },
        height: { ideal: 360 }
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
