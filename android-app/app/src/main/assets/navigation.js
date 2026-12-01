(() => {
  const button = document.getElementById("navigate");
  const destination = document.getElementById("destination");
  const status = document.getElementById("navStatus");
  const info = document.getElementById("routeInfo");

  if (!button || !destination || !window.maplibregl) {
    console.error("JARVIS 3D map engine unavailable.");
    if (status) status.textContent = "3D map engine unavailable.";
    return;
  }

  const searchButton = document.getElementById("navSearch");

  if (searchButton) {
    searchButton.addEventListener("click", () => button.click());
  }

  destination.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      button.click();
    }
  });

  let map = null;
  let userMarker = null;
  let destinationMarker = null;

  let is3DView = true;
  const viewToggle = document.getElementById("navViewToggle");

  if (viewToggle) {
    viewToggle.addEventListener("click", () => {
      is3DView = !is3DView;

      viewToggle.textContent = is3DView ? "2D" : "3D";
      viewToggle.setAttribute(
        "aria-label",
        is3DView ? "Switch to 2D map" : "Switch to 3D map"
      );

      if (map) {
        map.easeTo({
          pitch: is3DView ? 62 : 0,
          bearing: is3DView ? -18 : 0,
          duration: 850
        });
      }
    });
  }


  // Keep MapLibre fitted to the visible navigation screen.
  window.addEventListener("jarvis:navigation-open", () => {
    const fitMap = () => {
      if (map) map.resize();
    };
    requestAnimationFrame(() => {
      fitMap();
      setTimeout(fitMap, 150);
      setTimeout(fitMap, 450);
    });
  });



  function initializeMap(lat, lon) {
    if (!map) {
      map = new maplibregl.Map({
        container: "jarvisMap",
        style: "https://tiles.openfreemap.org/styles/bright",
        center: [lon, lat],
        zoom: 14,
        pitch: is3DView ? 62 : 0,
        bearing: is3DView ? -18 : 0,
        maxPitch: 75,
        antialias: true
      });

      map.addControl(
        new maplibregl.NavigationControl({ visualizePitch: true }),
        "top-left"
      );

      map.on("load", () => {
        const style = map.getStyle();

        // JARVIS HOLOGRAPHIC MAP PALETTE
        const jarvisColors = {
          "background": ["background-color", "#020b18"],
          "water": ["fill-color", "#031d32"],
          "water-intermittent": ["fill-color", "#06263b"],
          "building": ["fill-color", "#103c58"],
          "building-top": ["fill-color", "#176080"],
          "landcover-wood": ["fill-color", "#061c27"],
          "landcover-grass": ["fill-color", "#09232c"],
          "landcover-grass-park": ["fill-color", "#0b302e"],
          "landuse-residential": ["fill-color", "#091c2a"],
          "landuse-suburb": ["fill-color", "#0a2030"],
          "landuse-commercial": ["fill-color", "#102b3b"],
          "landuse-industrial": ["fill-color", "#102333"],
          "park": ["fill-color", "#0b302e"]
        };

        Object.entries(jarvisColors).forEach(([id, setting]) => {
          if (map.getLayer(id)) {
            try { map.setPaintProperty(id, setting[0], setting[1]); }
            catch (error) { console.warn("JARVIS layer:", id, error); }
          }
        });

        // Cyan main roads, orange secondary roads, subdued local roads.
        const roadColors = {
          "highway-motorway": "#00eaff",
          "highway-motorway-link": "#00cde8",
          "highway-trunk": "#00dfff",
          "highway-primary": "#00c8e8",
          "highway-secondary-tertiary": "#ff9d42",
          "highway-minor": "#268da9",
          "highway-link": "#36a9c2",
          "highway-path": "#397487",
          "bridge-motorway": "#00eaff",
          "bridge-trunk-primary": "#00dfff",
          "bridge-secondary-tertiary": "#ff9d42",
          "bridge-minor": "#268da9",
          "tunnel-motorway": "#087d9b",
          "tunnel-trunk-primary": "#087d9b",
          "tunnel-secondary-tertiary": "#b97839",
          "tunnel-minor": "#20556b"
        };

        Object.entries(roadColors).forEach(([id, color]) => {
          if (map.getLayer(id)) {
            try {
              map.setPaintProperty(id, "line-color", color);
              map.setPaintProperty(id, "line-opacity", 0.95);
              map.setPaintProperty(id, "line-blur", 0.45);
            } catch (error) {
              console.warn("JARVIS road:", id, error);
            }
          }
        });

        // Dark road casings create separation between glowing road colours.
        const casingLayers = [
          "highway-motorway-casing", "highway-trunk-casing",
          "highway-primary-casing", "highway-secondary-tertiary-casing",
          "highway-minor-casing", "highway-link-casing",
          "bridge-motorway-casing", "bridge-trunk-primary-casing",
          "bridge-secondary-tertiary-casing", "bridge-minor-casing"
        ];

        casingLayers.forEach(id => {
          if (map.getLayer(id)) {
            try {
              map.setPaintProperty(id, "line-color", "#061522");
              map.setPaintProperty(id, "line-opacity", 0.9);
            } catch (error) {}
          }
        });

        // Bright labels with a dark halo for readability.
        const labelLayers = [
          "label_city", "label_city_capital", "label_town",
          "label_village", "label_state",
          "label_country_1", "label_country_2", "label_country_3",
          "highway-name-major", "highway-name-minor",
          "waterway_line_label", "water_name_point_label",
          "water_name_line_label", "label_other",
          "poi_r1", "poi_r7", "poi_transit"
        ];

        labelLayers.forEach(id => {
          if (map.getLayer(id)) {
            try {
              map.setPaintProperty(id, "text-color", "#b9f7ff");
              map.setPaintProperty(id, "text-halo-color", "#03111f");
              map.setPaintProperty(id, "text-halo-width", 2);
              map.setPaintProperty(id, "text-halo-blur", 0.7);
            } catch (error) {
              console.warn("JARVIS label:", id, error);
            }
          }
        });


        const source = style.sources.openmaptiles;

        if (source) {
          const firstSymbol = style.layers.find(
            layer => layer.type === "symbol"
          );

          map.addLayer({
            id: "jarvis-3d-buildings",
            source: "openmaptiles",
            "source-layer": "building",
            type: "fill-extrusion",
            minzoom: 14,
            filter: ["!=", ["get", "hide_3d"], true],
            paint: {
              "fill-extrusion-color": "#087da8",
              "fill-extrusion-height": [
                "interpolate", ["linear"], ["zoom"],
                14, 0,
                15, ["coalesce", ["get", "render_height"], 8]
              ],
              "fill-extrusion-base": [
                "coalesce", ["get", "render_min_height"], 0
              ],
              "fill-extrusion-opacity": 0.62
            }
          }, firstSymbol ? firstSymbol.id : undefined);
        }

        map.resize();
      });

      map.on("error", event => {
        console.warn("JARVIS map:", event.error);
      });
    }

    setTimeout(() => {
      if (map) map.resize();
    }, 350);

    const element = document.createElement("div");
    element.className = "jarvis-location-marker is-stationary";
    element.innerHTML = `
      <span class="jarvis-stationary-dot"></span>
      <span class="jarvis-car-icon">
        <svg viewBox="0 0 40 48" aria-hidden="true">
          <path d="M12 5 Q20 1 28 5 L34 17 L37 34 Q37 40 31 41 L9 41 Q3 40 3 34 L6 17 Z"
            fill="#168dff" stroke="#d9f5ff" stroke-width="2"/>
          <path d="M10 17 L13 8 Q20 5 27 8 L30 17 Z"
            fill="#c8f5ff"/>
          <path d="M8 24 L32 24 L33 34 L7 34 Z"
            fill="#0757a5"/>
          <path d="M10 37 L15 37 M25 37 L30 37"
            stroke="#ffffff" stroke-width="2.5" stroke-linecap="round"/>
        </svg>
      </span>
    `;

    if (userMarker) {
      userMarker.setLngLat([lon, lat]);
    } else {
      userMarker = new maplibregl.Marker({
        element,
        anchor: "center"
      })
        .setLngLat([lon, lat])
        .setPopup(
          new maplibregl.Popup().setText("JARVIS: Your location")
        )
        .addTo(map);
    }

    return map;
  }

  async function calculateRoute(start, target) {
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${start[0]},${start[1]};${target[0]},${target[1]}` +
      `?overview=full&geometries=geojson`;

    const response = await fetch(url);

    if (!response.ok) {
      throw new Error("Route service unavailable.");
    }

    const data = await response.json();
    const route = data.routes && data.routes[0];

    if (!route) {
      throw new Error("No driving route found.");
    }

    return route;
  }

  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopImmediatePropagation();

    const place = destination.value.trim();

    if (!place) {
      status.textContent = "Enter a destination first.";
      return;
    }

    if (!navigator.geolocation) {
      status.textContent = "GPS is not supported.";
      return;
    }

    status.textContent = "CONNECTING TO GPS...";

    navigator.geolocation.getCurrentPosition(async position => {
      try {
        const start = [
          position.coords.longitude,
          position.coords.latitude
        ];

        const activeMap = initializeMap(start[1], start[0]);

        status.textContent = "SEARCHING DESTINATION...";

        const searchResponse = await fetch(
          "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" +
          encodeURIComponent(place)
        );

        if (!searchResponse.ok) {
          throw new Error("Destination search unavailable.");
        }

        const results = await searchResponse.json();

        if (!results.length) {
          throw new Error("Destination not found.");
        }

        const target = [
          Number(results[0].lon),
          Number(results[0].lat)
        ];

        status.textContent = "CALCULATING 3D ROUTE...";

        const route = await calculateRoute(start, target);

        if (destinationMarker) destinationMarker.remove();

        const destinationElement = document.createElement("div");
        destinationElement.className = "jarvis-destination-pin";

        destinationMarker = new maplibregl.Marker({
          element: destinationElement,
          anchor: "bottom"
        })
          .setLngLat(target)
          .setPopup(
            new maplibregl.Popup().setText(results[0].display_name)
          )
          .addTo(activeMap);

        const geojson = {
          type: "Feature",
          properties: {},
          geometry: route.geometry
        };

        const drawRoute = () => {
          if (activeMap.getLayer("jarvis-route-glow")) {
            activeMap.removeLayer("jarvis-route");
            activeMap.removeLayer("jarvis-route-glow");
            activeMap.removeSource("jarvis-route");
          }

          activeMap.addSource("jarvis-route", {
            type: "geojson",
            data: geojson
          });

          activeMap.addLayer({
            id: "jarvis-route-glow",
            type: "line",
            source: "jarvis-route",
            paint: {
              "line-color": "#00dfff",
              "line-width": 13,
              "line-opacity": 0.32,
              "line-blur": 5
            }
          });

          activeMap.addLayer({
            id: "jarvis-route",
            type: "line",
            source: "jarvis-route",
            paint: {
              "line-color": "#39efff",
              "line-width": 5,
              "line-opacity": 1
            }
          });
        };

        if (activeMap.isStyleLoaded()) {
          drawRoute();
        } else {
          activeMap.once("load", drawRoute);
        }

        const bounds = new maplibregl.LngLatBounds();
        route.geometry.coordinates.forEach(point => bounds.extend(point));

        activeMap.fitBounds(bounds, {
          padding: 65,
          pitch: 62,
          bearing: -18,
          duration: 1400
        });

        const km = (route.distance / 1000).toFixed(1);
        const mins = Math.round(route.duration / 60);

        info.textContent = `DISTANCE: ${km} KM | ETA: ${mins} MIN`;
        const startStopButton = document.getElementById("navStartStop");
        if (startStopButton) startStopButton.disabled = false;
        status.textContent = "JARVIS 3D ROUTE DISPLAYED.";

      } catch (error) {
        status.textContent = error.message || "Navigation unavailable.";
      }
    }, () => {
      status.textContent = "GPS unavailable. Allow location permission.";
    }, {
      enableHighAccuracy: true,
      timeout: 20000
    });
  }, true);

  // JARVIS LIVE DRIVING MODE
  const startStopButton = document.getElementById("navStartStop");
  let liveWatchId = null;
  let previousLivePosition = null;

  function getBearing(from, to) {
    const rad = Math.PI / 180;
    const lat1 = from[1] * rad;
    const lat2 = to[1] * rad;
    const dLon = (to[0] - from[0]) * rad;

    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

    return (Math.atan2(y, x) / rad + 360) % 360;
  }


  // JARVIS LOCATE ME — CURRENT GPS POSITION
  const locateButton = document.getElementById("navLocate");

  function locateMyPosition() {
    if (!navigator.geolocation) {
      status.textContent = "GPS is not supported.";
      return;
    }

    status.textContent = "LOCATING YOUR POSITION...";

    navigator.geolocation.getCurrentPosition(position => {
      const lat = position.coords.latitude;
      const lon = position.coords.longitude;

      const activeMap = initializeMap(lat, lon);

      activeMap.flyTo({
        center: [lon, lat],
        zoom: 16,
        pitch: is3DView ? 62 : 0,
        bearing: is3DView ? activeMap.getBearing() : 0,
        duration: 1200
      });

      status.textContent = "YOUR CURRENT LOCATION FOUND.";
    }, error => {
      status.textContent = "Unable to locate you. Check GPS permission.";
      console.warn("JARVIS locate:", error);
    }, {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 20000
    });
  }

  if (locateButton) {
    locateButton.addEventListener("click", locateMyPosition);
  }

  function stopLiveNavigation() {
    if (liveWatchId !== null) {
      navigator.geolocation.clearWatch(liveWatchId);
      liveWatchId = null;
    }

    previousLivePosition = null;

    if (startStopButton) {
      startStopButton.textContent = "START";
    }

    if (status) status.textContent = "LIVE NAVIGATION STOPPED.";
  }

  function startLiveNavigation() {
    if (!map || !destinationMarker) {
      status.textContent = "Calculate a destination route first.";
      return;
    }

    if (!navigator.geolocation) {
      status.textContent = "GPS is not supported.";
      return;
    }

    status.textContent = "STARTING LIVE GPS...";
    startStopButton.textContent = "STOP";
    button.style.display = "none";

    liveWatchId = navigator.geolocation.watchPosition(position => {
      const coords = position.coords;
      const current = [coords.longitude, coords.latitude];

      const movementMeters = previousLivePosition
        ? Math.hypot(
            (current[0] - previousLivePosition[0]) *
              111320 * Math.cos(coords.latitude * Math.PI / 180),
            (current[1] - previousLivePosition[1]) * 110540
          )
        : 0;

      if (userMarker) {
        userMarker.setLngLat(current);
      }

      let heading = Number.isFinite(coords.heading)
        ? coords.heading
        : null;

      if (heading === null && previousLivePosition) {
        const moved = Math.abs(current[0] - previousLivePosition[0]) +
          Math.abs(current[1] - previousLivePosition[1]);

        if (moved > 0.00001) {
          heading = getBearing(previousLivePosition, current);
        }
      }

      const moving = (Number.isFinite(coords.speed) && coords.speed >= 2.5)
        || movementMeters >= 4.5;

      if (userMarker) {
        const markerElement = userMarker.getElement();
        markerElement.classList.toggle("is-moving", moving);

        if (heading !== null && moving) {
          markerElement.style.setProperty("--jarvis-heading", `${heading}deg`);
        } else {
          markerElement.style.setProperty("--jarvis-heading", "0deg");
        }
      }

      previousLivePosition = current;

      const camera = {
        center: current,
        pitch: is3DView ? 62 : 0,
        zoom: Math.max(map.getZoom(), 15.5),
        duration: 700
      };

      if (heading !== null) {
        camera.bearing = heading;
      }

      map.easeTo(camera);
      status.textContent = "JARVIS LIVE NAVIGATION ACTIVE.";
    }, error => {
      stopLiveNavigation();
      status.textContent = "GPS update failed. Check location permission.";
      console.warn("JARVIS GPS:", error);
    }, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 15000
    });
  }

  if (startStopButton) {
    startStopButton.addEventListener("click", () => {
      if (liveWatchId !== null) {
        stopLiveNavigation();
      } else {
        startLiveNavigation();
      }
    });
  }

  window.addEventListener("jarvis:navigation-close", stopLiveNavigation);

})();
