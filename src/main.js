import * as THREE from 'three';
import { loadBodyModel, createHolographicEffects, animateEffects, animateBody, highlightBody, clearBodyHighlight, animateHighlight } from './bodyModel.js';
import { scenarios } from './scenarios.js';
import { getApiKey, saveApiKey, captureFrame, analyzeInjury, narrateAnalysis, stopAnalysisNarration } from './groqVision.js';
import './style.css';

// ─── STATE ─────────────────────────────────────────────────────
let scene, camera, renderer;
let bodyModel, effectsGroup;
let cprInterval = null;
let currentScenario = null;
let currentMode = 'tutorial'; // 'tutorial' or 'analysis'
let isAnalyzing = false;
let lastAnalysis = null;

// Pre-loaded model promise (starts loading immediately)
let preloadedModelPromise = null;

// WebXR state
let xrHitTestSource = null;
let xrRefSpace = null;
let reticle = null;
let bodyPlaced = false;
let isXRMode = false;

// Touch / drag / pinch state
const raycaster = new THREE.Raycaster();
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const touchNDC = new THREE.Vector2();
let isDraggingModel = false;
let touchStartTime = 0;
let initialPinchDist = 0;
let initialScale = 1;
let currentModelScale = 1;
let isMouseDragging = false;
let mouseDownTime = 0;
let hasCameraFeed = false;

// Device orientation AR (non-XR)
const deviceQuaternion = new THREE.Quaternion();
const _computedQuaternion = new THREE.Quaternion(); // recomputed every frame
let hasDeviceOrientation = false;
const _zee = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

// Store raw sensor values — quaternion is recomputed every frame from these
let _rawAlpha = 0, _rawBeta = 0, _rawGamma = 0;

// Track screen orientation angle in real-time (handles portrait ↔ landscape)
let screenOrientationAngle = 0;
function updateScreenOrientation() {
  if (screen.orientation && screen.orientation.angle !== undefined) {
    screenOrientationAngle = screen.orientation.angle;
  } else if (window.orientation !== undefined) {
    screenOrientationAngle = window.orientation;
  }
}
updateScreenOrientation();
if (screen.orientation) {
  screen.orientation.addEventListener('change', () => {
    updateScreenOrientation();
    handleResize();
  });
}
window.addEventListener('orientationchange', () => {
  updateScreenOrientation();
  setTimeout(handleResize, 150);
});

// Non-XR reticle
let nonXRReticle = null;

// Pre-allocated temp vectors (avoid GC pressure in render loop)
const _tempFwd = new THREE.Vector3();
const _tempFloorTarget = new THREE.Vector3();

// ─── DOM ELEMENTS ──────────────────────────────────────────────
const loadingScreen = document.getElementById('loading-screen');
const startBtn = document.getElementById('start-btn');
const arContainer = document.getElementById('ar-container');
const cameraFeed = document.getElementById('camera-feed');
const threeCanvas = document.getElementById('three-canvas');
const hud = document.getElementById('hud');
const hudStatusText = document.getElementById('hud-status-text');
const hudInstruction = document.getElementById('hud-instruction');
const bodyPrompt = document.getElementById('body-prompt');
const scenarioPanel = document.getElementById('scenario-panel');
const scenarioGrid = document.getElementById('scenario-grid');
const closeScenarios = document.getElementById('close-scenarios');
const educationPanel = document.getElementById('education-panel');
const backToScenarios = document.getElementById('back-to-scenarios');
const callEmergency = document.getElementById('call-emergency');
const cprToggle = document.getElementById('cpr-toggle');
const cprBeat = document.getElementById('cpr-beat');
const narrateBtn = document.getElementById('narrate-btn');

// Analysis mode DOM elements
const modeSwitcher = document.getElementById('mode-switcher');
const tabTutorial = document.getElementById('tab-tutorial');
const tabAnalysis = document.getElementById('tab-analysis');
const analysisOverlay = document.getElementById('analysis-overlay');
const analyzeBtn = document.getElementById('analyze-btn');
const analyzeBtnText = analyzeBtn?.querySelector('.analyze-btn-text');
const analysisHint = document.getElementById('analysis-hint');
const analysisResults = document.getElementById('analysis-results');
const analysisResultIcon = document.getElementById('analysis-result-icon');
const analysisResultTitle = document.getElementById('analysis-result-title');
const analysisResultSev = document.getElementById('analysis-result-severity');
const analysisResultDesc = document.getElementById('analysis-result-desc');
const analysisResultSteps = document.getElementById('analysis-result-steps');
const analysisResultWarn = document.getElementById('analysis-result-warning');
const analysisNarrateBtn = document.getElementById('analysis-narrate-btn');
const analysisCloseBtn = document.getElementById('analysis-close-btn');
const apikeyDialog = document.getElementById('apikey-dialog');
const apikeyInput = document.getElementById('apikey-input');
const apikeySave = document.getElementById('apikey-save');
const apikeyCancel = document.getElementById('apikey-cancel');

// ─── LOADING ANIMATION ────────────────────────────────────────
function initLoading() {
  const statusEl = document.querySelector('.loading-status');
  const messages = [
    'INITIALIZING SYSTEMS...',
    'LOADING AR MODULES...',
    'CALIBRATING CAMERA INTERFACE...',
    'PREPARING MEDICAL DATABASE...',
    'SYSTEMS ONLINE',
  ];
  let i = 0;
  const interval = setInterval(() => {
    i++;
    if (i < messages.length) statusEl.textContent = messages[i];
    if (i >= messages.length) {
      clearInterval(interval);
      startBtn.classList.remove('hidden');
    }
  }, 600);
}

// ─── EARLY CAMERA PERMISSION (requested on page load) ─────────
let earlyStreamPromise = null;
function requestCameraEarly() {
  earlyStreamPromise = navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
  }).catch((err) => {
    console.warn('Early camera permission denied or unavailable:', err);
    return null;
  });
}
// Fire immediately so the browser prompts for camera as soon as the page loads
requestCameraEarly();

// Start pre-loading the GLTF model immediately (runs in parallel with loading screen)
preloadedModelPromise = loadBodyModel().catch((err) => {
  console.warn('Model pre-load failed, will retry later:', err);
  return null;
});

// ─── CAMERA FALLBACK (non-XR) ──────────────────────────────────
async function startCameraFallback() {
  try {
    // Reuse the stream obtained from the early permission request
    const stream = earlyStreamPromise ? await earlyStreamPromise : await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (!stream) throw new Error('No camera stream available');
    cameraFeed.srcObject = stream;
    await cameraFeed.play();
    hasCameraFeed = true;
    return true;
  } catch (err) {
    console.warn('Camera not available:', err);
    cameraFeed.style.display = 'none';
    arContainer.style.background = 'linear-gradient(180deg, #0a0e17 0%, #0d1520 40%, #111d2e 100%)';
    return false;
  }
}

// ─── RETICLE (surface indicator for XR) ───────────────────────
function createReticle() {
  const group = new THREE.Group();

  // Outer ring
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x00ccff, transparent: true, opacity: 0.7, side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.08, 0.1, 16), ringMat);
  ring.rotation.x = -Math.PI / 2;
  group.add(ring);

  // Center dot
  const dotMat = new THREE.MeshBasicMaterial({
    color: 0x00ffff, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
  });
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.015, 8), dotMat);
  dot.rotation.x = -Math.PI / 2;
  dot.position.y = 0.001;
  group.add(dot);

  // Pulsing outer ring
  const pulseMat = new THREE.MeshBasicMaterial({
    color: 0x00aaff, transparent: true, opacity: 0.3, side: THREE.DoubleSide,
  });
  const pulse = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.135, 16), pulseMat);
  pulse.rotation.x = -Math.PI / 2;
  pulse.name = 'reticlePulse';
  group.add(pulse);

  group.matrixAutoUpdate = false;
  return group;
}

// ─── THREE.JS SETUP ───────────────────────────────────────────
async function initThree() {
  scene = new THREE.Scene();

  camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.01, 100);
  camera.position.set(0, 0.5, 2.5);
  camera.lookAt(0, -0.8, 0);

  renderer = new THREE.WebGLRenderer({
    canvas: threeCanvas,
    alpha: true,
    antialias: false,
    powerPreference: 'high-performance',
  });
  renderer.setSize(innerWidth, innerHeight);
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setClearColor(0x000000, 0);
  // XR enabled later only if WebXR session starts successfully

  // Lighting
  scene.add(new THREE.AmbientLight(0x004488, 0.5));
  const dir = new THREE.DirectionalLight(0x00aaff, 1);
  dir.position.set(0, 5, 3);
  scene.add(dir);
  const pt = new THREE.PointLight(0x00ccff, 1.5, 5);
  pt.position.set(0, 0, 1);
  scene.add(pt);

  // Use pre-loaded model if available, otherwise load now
  bodyModel = (preloadedModelPromise ? await preloadedModelPromise : null) || await loadBodyModel();
  bodyModel.visible = false;
  scene.add(bodyModel);

  // Holographic effects — hidden until body is placed
  effectsGroup = createHolographicEffects();
  effectsGroup.visible = false;
  scene.add(effectsGroup);

  // Surface reticle (XR only)
  reticle = createReticle();
  reticle.visible = false;
  scene.add(reticle);

  // Non-XR surface reticle (device orientation AR)
  nonXRReticle = createReticle();
  nonXRReticle.matrixAutoUpdate = true;
  nonXRReticle.visible = false;
  scene.add(nonXRReticle);

  // Unified resize/orientation handler
  window.addEventListener('resize', handleResize);
}

// ─── RESIZE / ORIENTATION CHANGE ──────────────────────────────
let _resizeTimer = 0;
function handleResize() {
  clearTimeout(_resizeTimer);
  _resizeTimer = setTimeout(() => {
    if (!isXRMode && camera && renderer) {
      camera.aspect = innerWidth / innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(innerWidth, innerHeight);
    }
  }, 80);
}

// ─── WebXR AR SESSION ─────────────────────────────────────────
async function startXR() {
  if (!navigator.xr) return false;
  try {
    const ok = await navigator.xr.isSessionSupported('immersive-ar');
    if (!ok) return false;
  } catch { return false; }

  try {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: arContainer },
    });

    isXRMode = true;
    cameraFeed.style.display = 'none';

    // Enable XR on renderer now that we have a real session
    renderer.xr.enabled = true;
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(session);

    xrRefSpace = await session.requestReferenceSpace('local');

    // Hit-test source from viewer center (screen center)
    const viewerSpace = await session.requestReferenceSpace('viewer');
    xrHitTestSource = await session.requestHitTestSource({ space: viewerSpace });

    // XR controller for tap-to-place
    const controller = renderer.xr.getController(0);
    controller.addEventListener('select', onXRSelect);
    scene.add(controller);

    session.addEventListener('end', () => {
      isXRMode = false;
      bodyPlaced = false;
      xrHitTestSource = null;
      xrRefSpace = null;
    });

    hudStatusText.textContent = 'SCANNING...';
    hudInstruction.innerHTML = '<span class="pulse-icon blink">◎</span> POINT AT A FLAT SURFACE';

    return true;
  } catch (err) {
    console.warn('WebXR session failed:', err);
    return false;
  }
}

function onXRSelect() {
  if (currentMode !== 'tutorial') return;
  if (!bodyPlaced && reticle.visible) {
    // Place body at detected surface
    const pos = new THREE.Vector3();
    pos.setFromMatrixPosition(reticle.matrix);

    bodyModel.position.copy(pos);
    bodyModel.userData.baseY = pos.y;
    effectsGroup.position.copy(pos);

    bodyModel.visible = true;
    effectsGroup.visible = true;
    reticle.visible = false;
    bodyPlaced = true;

    showBodyUI();
  } else if (bodyPlaced) {
    // After placement, tap opens scenarios
    if (scenarioPanel.classList.contains('hidden') && educationPanel.classList.contains('hidden')) {
      openScenarioPanel();
    }
  }
}

// ─── UNIFIED RENDER LOOP ─────────────────────────────────────
function onFrame(timestamp, frame) {
  const time = (timestamp || performance.now()) * 0.001;

  // XR hit-test: update reticle while body not yet placed
  if (frame && xrHitTestSource && xrRefSpace && !bodyPlaced) {
    const results = frame.getHitTestResults(xrHitTestSource);
    if (results.length > 0) {
      const pose = results[0].getPose(xrRefSpace);
      if (pose) {
        reticle.visible = true;
        reticle.matrix.fromArray(pose.transform.matrix);
        hudStatusText.textContent = 'SURFACE FOUND';
        hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP TO PLACE THE BODY';
      }
    } else {
      reticle.visible = false;
      hudStatusText.textContent = 'SCANNING...';
      hudInstruction.innerHTML = '<span class="pulse-icon blink">◎</span> POINT AT A FLAT SURFACE';
    }
  }

  // Non-XR: compute camera quaternion from raw sensor values + current screen angle
  // Recomputing every frame ensures screen orientation changes are applied instantly
  // with no race condition between orientation and sensor events.
  if (!isXRMode && hasDeviceOrientation) {
    // Build quaternion from latest raw sensor + current screen angle
    _euler.set(_rawBeta, _rawAlpha, -_rawGamma, 'YXZ');
    _computedQuaternion.setFromEuler(_euler);
    _computedQuaternion.multiply(_q1); // camera looks out -Z, not +Y
    _q0.setFromAxisAngle(_zee, -screenOrientationAngle * (Math.PI / 180));
    _computedQuaternion.multiply(_q0);

    // Smooth slerp toward the computed target
    deviceQuaternion.slerp(_computedQuaternion, 0.35);
    camera.quaternion.copy(deviceQuaternion);
  }

  // Non-XR reticle: show as floor target when not yet placed
  if (!isXRMode && fallbackScanDone && !bodyPlaced && nonXRReticle) {
    // Project reticle onto floor in the camera's forward direction
    _tempFwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    if (_tempFwd.y < -0.05) {
      // Intersect with floor plane y=0
      const t = -camera.position.y / _tempFwd.y;
      if (t > 0 && t < 20) {
        nonXRReticle.position.set(
          camera.position.x + _tempFwd.x * t,
          0.01,
          camera.position.z + _tempFwd.z * t
        );
        nonXRReticle.visible = true;
        // Pulse reticle
        const pulse = nonXRReticle.getObjectByName('reticlePulse');
        if (pulse) {
          const s = 1 + Math.sin(time * 4) * 0.2;
          pulse.scale.set(s, s, 1);
        }
      }
    } else {
      nonXRReticle.visible = false;
    }
  }

  // Animate body + effects if visible
  if (bodyModel && bodyModel.visible) {
    animateBody(bodyModel, time);
    animateEffects(effectsGroup, time);
    animateHighlight(time);
  }

  renderer.render(scene, camera);
}

// ─── SHOW BODY UI (after placement) ──────────────────────────
function showBodyUI() {
  bodyPrompt.classList.remove('hidden');
  hudStatusText.textContent = 'AR ACTIVE';
  hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP THE BODY TO BEGIN EMERGENCY TRAINING';
  hudInstruction.classList.add('alert');
}

// ─── DEVICE ORIENTATION AR (real phone rotation tracking) ────
let _lastOrientationTime = 0;

function startDeviceOrientation() {
  const handler = (e) => {
    if (e.alpha === null) return;
    _lastOrientationTime = performance.now();

    // Store raw sensor values — quaternion is recomputed every frame in onFrame()
    _rawAlpha = THREE.MathUtils.degToRad(e.alpha);
    _rawBeta = THREE.MathUtils.degToRad(e.beta);
    _rawGamma = THREE.MathUtils.degToRad(e.gamma);

    if (!hasDeviceOrientation) {
      // First reading — snap camera instantly instead of slerping from identity
      _euler.set(_rawBeta, _rawAlpha, -_rawGamma, 'YXZ');
      deviceQuaternion.setFromEuler(_euler);
      deviceQuaternion.multiply(_q1);
      _q0.setFromAxisAngle(_zee, -screenOrientationAngle * (Math.PI / 180));
      deviceQuaternion.multiply(_q0);
      hasDeviceOrientation = true;
    }
  };

  // Use 'deviceorientationabsolute' where available for better compass accuracy
  const absoluteSupported = 'ondeviceorientationabsolute' in window;

  // iOS 13+ requires permission
  if (typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function') {
    DeviceOrientationEvent.requestPermission()
      .then((perm) => {
        if (perm === 'granted') {
          if (absoluteSupported) {
            window.addEventListener('deviceorientationabsolute', handler, true);
          } else {
            window.addEventListener('deviceorientation', handler, true);
          }
        }
      })
      .catch(console.warn);
  } else {
    if (absoluteSupported) {
      window.addEventListener('deviceorientationabsolute', handler, true);
    } else {
      window.addEventListener('deviceorientation', handler, true);
    }
  }
}

// ─── NON-XR FALLBACK (real camera + device orientation AR) ───
let fallbackScanDone = false;
let fallbackReady = false;

async function startFallback() {
  // 1) Request camera
  const gotCamera = await startCameraFallback();

  // 2) Start device orientation tracking for real phone-movement AR
  startDeviceOrientation();

  // 3) Set camera for AR view — position and look-at will be driven by device orientation
  camera.position.set(0, 1.6, 0); // Eye height ~1.6m
  camera.lookAt(0, 0, -1);

  hudStatusText.textContent = 'SCANNING...';
  hudInstruction.innerHTML = '<span class="pulse-icon blink">◎</span> MOVE PHONE SLOWLY — DETECTING SURFACE';

  // Surface detection + calibration (~2.5s)
  let progress = 0;
  const scanInterval = setInterval(() => {
    progress += 15 + Math.random() * 10;
    if (progress >= 100) {
      clearInterval(scanInterval);
      progress = 100;
      fallbackScanDone = true;
      fallbackReady = true;
      hudStatusText.textContent = 'SURFACE FOUND';
      hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP ON THE FLOOR TO PLACE THE BODY';
      // Show reticle in the center of the floor
      nonXRReticle.visible = true;
      nonXRReticle.position.set(0, 0, -2);
    } else {
      hudStatusText.textContent = `SCANNING ${Math.round(progress)}%`;
    }
  }, 500);
}

// ─── Non-XR: Raycast pointer to virtual floor ────────────────
function getFloorIntersection(x, y) {
  touchNDC.set(
    (x / window.innerWidth) * 2 - 1,
    -(y / window.innerHeight) * 2 + 1
  );
  raycaster.setFromCamera(touchNDC, camera);
  const hit = raycaster.ray.intersectPlane(floorPlane, _tempFloorTarget);
  return hit ? _tempFloorTarget.clone() : null;
}

function onFallbackTap(x, y) {
  if (currentMode !== 'tutorial') return;
  if (!fallbackScanDone) return;

  const floorPos = getFloorIntersection(x, y);
  if (!floorPos) return;

  if (!bodyPlaced) {
    // Place the body at the tapped floor position
    bodyModel.position.copy(floorPos);
    bodyModel.userData.baseY = floorPos.y;
    effectsGroup.position.copy(floorPos);
    bodyModel.visible = true;
    effectsGroup.visible = true;
    nonXRReticle.visible = false;
    bodyPlaced = true;
    showBodyUI();
  }
}

// ─── TOUCH GESTURE HANDLING (non-XR: drag to move, pinch to scale) ──
function onTouchStart(e) {
  if (isXRMode) return;
  if (!bodyPlaced) return;

  if (e.touches.length === 1) {
    touchStartTime = performance.now();
    const t = e.touches[0];
    const floorPos = getFloorIntersection(t.clientX, t.clientY);
    if (floorPos && bodyModel.visible) {
      // Check if touch is near the body
      const dx = floorPos.x - bodyModel.position.x;
      const dz = floorPos.z - bodyModel.position.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < 1.5) {
        isDraggingModel = true;
        e.preventDefault();
      }
    }
  } else if (e.touches.length === 2) {
    // Pinch to scale
    isDraggingModel = false;
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    initialPinchDist = Math.sqrt(dx * dx + dy * dy);
    initialScale = currentModelScale;
    e.preventDefault();
  }
}

function onTouchMove(e) {
  if (isXRMode) return;

  if (e.touches.length === 1 && isDraggingModel) {
    const t = e.touches[0];
    const floorPos = getFloorIntersection(t.clientX, t.clientY);
    if (floorPos) {
      bodyModel.position.x = floorPos.x;
      bodyModel.position.z = floorPos.z;
      bodyModel.userData.baseY = floorPos.y;
      effectsGroup.position.x = floorPos.x;
      effectsGroup.position.z = floorPos.z;
    }
    e.preventDefault();
  } else if (e.touches.length === 2) {
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (initialPinchDist > 0) {
      const scaleFactor = dist / initialPinchDist;
      currentModelScale = Math.max(0.3, Math.min(3, initialScale * scaleFactor));
      bodyModel.scale.setScalar(currentModelScale);
      effectsGroup.scale.setScalar(currentModelScale);
    }
    e.preventDefault();
  }
}

function onTouchEnd(e) {
  if (isXRMode) return;
  const wasDragging = isDraggingModel;
  const elapsed = performance.now() - touchStartTime;
  isDraggingModel = false;
  initialPinchDist = 0;

  // Short tap (not a drag) → open scenario panel
  if (!wasDragging && elapsed < 250 && e.changedTouches && e.changedTouches.length === 1) {
    if (bodyPlaced && scenarioPanel.classList.contains('hidden') && educationPanel.classList.contains('hidden')) {
      openScenarioPanel();
    }
  }
}

// ─── REPOSITION BUTTON ──────────────────────────────────────
const repositionBtn = document.getElementById('reposition-btn');
function enableReposition() {
  if (!bodyPlaced) return;

  // Close any open panels
  stopCPR();
  stopNarration();
  clearBodyHighlight();
  currentScenario = null;
  scenarioPanel.classList.remove('animate-in');
  scenarioPanel.classList.add('hidden');
  scenarioPanel.classList.remove('animate-out');
  educationPanel.classList.remove('animate-in');
  educationPanel.classList.add('hidden');
  educationPanel.classList.remove('animate-out');

  bodyPlaced = false;
  bodyModel.visible = false;
  effectsGroup.visible = false;
  if (!isXRMode) nonXRReticle.visible = true;
  bodyPrompt.classList.add('hidden');
  hudInstruction.classList.remove('alert');
  hudStatusText.textContent = 'REPOSITIONING...';
  hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP ON THE FLOOR TO PLACE THE BODY';
}

// ─── SCENARIO PANEL ───────────────────────────────────────────
function buildScenarioGrid() {
  scenarioGrid.innerHTML = '';
  scenarios.forEach((s) => {
    const card = document.createElement('button');
    card.className = 'scenario-card';
    card.innerHTML = `
      <div class="card-icon">${s.icon}</div>
      <div class="card-title">${s.title}</div>
      <div class="card-desc">${s.shortDesc}</div>
      <div class="card-severity ${s.severity.toLowerCase()}">${s.severity}</div>
    `;
    card.addEventListener('click', () => openEducation(s));
    scenarioGrid.appendChild(card);
  });
}

function openScenarioPanel() {
  bodyPrompt.classList.add('hidden');
  scenarioPanel.classList.remove('hidden', 'animate-out');
  scenarioPanel.classList.add('animate-in');
  hudInstruction.innerHTML = '<span class="pulse-icon">⚕</span> SELECT A SCENARIO TO LEARN';
}

function closeScenarioPanel() {
  scenarioPanel.classList.remove('animate-in');
  scenarioPanel.classList.add('animate-out');
  setTimeout(() => {
    scenarioPanel.classList.add('hidden');
    scenarioPanel.classList.remove('animate-out');
    bodyPrompt.classList.remove('hidden');
    hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP THE BODY TO BEGIN EMERGENCY TRAINING';
  }, 400);
}

// ─── EDUCATION PANEL ──────────────────────────────────────────
// Cache education DOM elements once
const eduIcon = document.getElementById('edu-icon');
const eduTitle = document.getElementById('edu-title');
const eduSeverity = document.getElementById('edu-severity');
const eduDescription = document.getElementById('edu-description');
const eduSymptoms = document.getElementById('edu-symptoms');
const eduSteps = document.getElementById('edu-steps');
const eduWarnings = document.getElementById('edu-warnings');
const eduCprGuide = document.getElementById('edu-cpr-guide');

function openEducation(scenario) {
  stopNarration();
  currentScenario = scenario;
  scenarioPanel.classList.remove('animate-in');
  scenarioPanel.classList.add('animate-out');
  setTimeout(() => {
    scenarioPanel.classList.add('hidden');
    scenarioPanel.classList.remove('animate-out');
  }, 400);
  educationPanel.classList.remove('hidden', 'animate-out');
  educationPanel.classList.add('animate-in');
  // backdrop stays visible

  eduIcon.textContent = scenario.icon;
  eduIcon.style.color = scenario.color;
  eduTitle.textContent = scenario.title;
  eduSeverity.textContent = scenario.severity;
  eduSeverity.className = `severity-badge ${scenario.severity.toLowerCase()}`;
  eduDescription.textContent = scenario.description;

  // Symptoms — build HTML string in one pass instead of N DOM mutations
  eduSymptoms.innerHTML = scenario.symptoms.map(s => `<li>${s}</li>`).join('');

  // Steps
  eduSteps.innerHTML = scenario.steps.map(s => `<li>${s}</li>`).join('');

  // Warnings
  eduWarnings.innerHTML = scenario.warnings.map(w => `<div class="warning-item">${w}</div>`).join('');

  // CPR section
  if (scenario.hasCPR) {
    eduCprGuide.classList.remove('hidden');
  } else {
    eduCprGuide.classList.add('hidden');
  }

  hudInstruction.innerHTML = `<span class="pulse-icon" style="color:${scenario.color}">⚕</span> LEARNING: ${scenario.title}`;

  // Scroll to top
  document.querySelector('.edu-content').scrollTop = 0;

  // Highlight the body in the scenario color
  if (scenario.color) {
    highlightBody(scenario.color);
  }
}

function closeEducation() {
  stopCPR();
  stopNarration();
  clearBodyHighlight();
  currentScenario = null;
  educationPanel.classList.remove('animate-in');
  educationPanel.classList.add('animate-out');
  setTimeout(() => {
    educationPanel.classList.add('hidden');
    educationPanel.classList.remove('animate-out');
    openScenarioPanel();
  }, 400);
}

// ─── CPR METRONOME ────────────────────────────────────────────
let audioCtx = null;

function cprBeep() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.frequency.value = 600;
    gain.gain.value = 0.15;
    osc.start();
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.1);
    osc.stop(audioCtx.currentTime + 0.1);
    // Disconnect nodes after playback to prevent memory leaks
    osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  } catch (e) { /* audio unavailable */ }
}

function startCPR() {
  if (cprInterval) return;
  const intervalMs = (60 / 110) * 1000;

  cprToggle.textContent = 'STOP METRONOME';
  cprToggle.classList.add('active');

  cprInterval = setInterval(() => {
    cprBeat.classList.add('beat');
    setTimeout(() => cprBeat.classList.remove('beat'), 150);
    cprBeep();
  }, intervalMs);
}

function stopCPR() {
  if (cprInterval) {
    clearInterval(cprInterval);
    cprInterval = null;
  }
  if (cprToggle) {
    cprToggle.textContent = 'START METRONOME';
    cprToggle.classList.remove('active');
  }
}
// ─── VOICE NARRATION ──────────────────────────────────────────────────────
let isNarrating = false;
let narrationParts = [];
let narrationIndex = 0;

function startNarration(scenario) {
  stopNarration();
  if (!('speechSynthesis' in window)) return;

  narrationParts = [scenario.description, ...scenario.steps];
  narrationIndex = 0;
  isNarrating = true;
  narrateBtn.textContent = '⏸ STOP';
  narrateBtn.classList.add('active');
  narrateStep();
}

function narrateStep() {
  if (!isNarrating || narrationIndex >= narrationParts.length) {
    stopNarration();
    return;
  }

  updateNarrationHighlight(narrationIndex);

  const utterance = new SpeechSynthesisUtterance(narrationParts[narrationIndex]);
  utterance.rate = 0.95;
  utterance.onend = () => {
    narrationIndex++;
    if (isNarrating) narrateStep();
  };
  utterance.onerror = () => stopNarration();
  speechSynthesis.speak(utterance);
}

function stopNarration() {
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  isNarrating = false;
  narrationParts = [];
  narrationIndex = 0;
  if (narrateBtn) {
    narrateBtn.textContent = '🔊 NARRATE';
    narrateBtn.classList.remove('active');
  }
  clearNarrationHighlight();
}

function updateNarrationHighlight(index) {
  clearNarrationHighlight();
  if (index === 0) {
    eduDescription.classList.add('narrating');
    eduDescription.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else {
    const items = eduSteps.querySelectorAll('li');
    if (items[index - 1]) {
      items[index - 1].classList.add('narrating');
      items[index - 1].scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function clearNarrationHighlight() {
  if (eduDescription) eduDescription.classList.remove('narrating');
  if (eduSteps) eduSteps.querySelectorAll('.narrating').forEach(el => el.classList.remove('narrating'));
}
// ─── EVENT LISTENERS ──────────────────────────────────────────
startBtn.addEventListener('click', async () => {
  // Request fullscreen to hide browser address bar on mobile
  try {
    const el = document.documentElement;
    if (el.requestFullscreen) {
      await el.requestFullscreen();
    } else if (el.webkitRequestFullscreen) {
      await el.webkitRequestFullscreen();
    } else if (el.msRequestFullscreen) {
      await el.msRequestFullscreen();
    }
  } catch (e) {
    // Fullscreen not supported or denied — continue anyway
    console.warn('Fullscreen not available:', e);
  }

  loadingScreen.classList.add('fade-out');
  setTimeout(() => {
    loadingScreen.classList.add('hidden');
    arContainer.classList.remove('hidden');
  }, 500);

  await initThree();

  // Try real WebXR AR first, fall back to camera overlay
  const xrOk = await startXR();
  if (!xrOk) {
    await startFallback();
  }

  // Unified animation loop (works for both XR and non-XR)
  renderer.setAnimationLoop(onFrame);
});

// Tap on body prompt to open scenarios
bodyPrompt.addEventListener('click', openScenarioPanel);

closeScenarios.addEventListener('click', closeScenarioPanel);
backToScenarios.addEventListener('click', closeEducation);

callEmergency.addEventListener('click', () => {
  if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
    window.location.href = 'tel:911';
  } else {
    alert('In a real emergency, dial 911 (US), 999 (UK), or 112 (EU) immediately.');
  }
});

cprToggle.addEventListener('click', () => {
  if (cprInterval) {
    stopCPR();
  } else {
    startCPR();
  }
});

narrateBtn.addEventListener('click', () => {
  if (isNarrating) {
    stopNarration();
  } else if (currentScenario) {
    startNarration(currentScenario);
  }
});

// Touch on the 3D canvas — drag to move, tap to place / open scenarios
threeCanvas.addEventListener('touchstart', (e) => {
  if (isXRMode) return;
  if (!fallbackScanDone) return;

  if (!bodyPlaced) {
    // Tap to place
    if (e.touches.length === 1) {
      onFallbackTap(e.touches[0].clientX, e.touches[0].clientY);
    }
    return;
  }
  onTouchStart(e);
}, { passive: false });

threeCanvas.addEventListener('touchmove', (e) => {
  onTouchMove(e);
}, { passive: false });

threeCanvas.addEventListener('touchend', (e) => {
  onTouchEnd(e);
}, { passive: false });

// Mouse fallback (desktop) — click to place, drag to move
threeCanvas.addEventListener('mousedown', (e) => {
  if (isXRMode) return;
  mouseDownTime = performance.now();
  if (!fallbackScanDone) return;

  if (!bodyPlaced) {
    onFallbackTap(e.clientX, e.clientY);
    return;
  }
  // Check if clicking near the model
  const floorPos = getFloorIntersection(e.clientX, e.clientY);
  if (floorPos && bodyModel.visible) {
    const dx = floorPos.x - bodyModel.position.x;
    const dz = floorPos.z - bodyModel.position.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist < 1.5) {
      isMouseDragging = true;
    }
  }
});

threeCanvas.addEventListener('mousemove', (e) => {
  if (isXRMode || !isMouseDragging) return;
  const floorPos = getFloorIntersection(e.clientX, e.clientY);
  if (floorPos) {
    bodyModel.position.x = floorPos.x;
    bodyModel.position.z = floorPos.z;
    bodyModel.userData.baseY = floorPos.y;
    effectsGroup.position.x = floorPos.x;
    effectsGroup.position.z = floorPos.z;
  }
});

threeCanvas.addEventListener('mouseup', (e) => {
  if (isXRMode) return;
  const wasDrag = isMouseDragging;
  const elapsed = performance.now() - mouseDownTime;
  isMouseDragging = false;

  // Short click (not drag) → open scenarios
  if (!wasDrag && elapsed < 300 && bodyPlaced &&
    scenarioPanel.classList.contains('hidden') && educationPanel.classList.contains('hidden')) {
    openScenarioPanel();
  }
});

// Desktop scroll to scale
threeCanvas.addEventListener('wheel', (e) => {
  if (isXRMode || !bodyPlaced) return;
  e.preventDefault();
  const delta = e.deltaY > 0 ? 0.95 : 1.05;
  currentModelScale = Math.max(0.3, Math.min(3, currentModelScale * delta));
  bodyModel.scale.setScalar(currentModelScale);
  effectsGroup.scale.setScalar(currentModelScale);
}, { passive: false });

// Reposition button
if (repositionBtn) {
  repositionBtn.addEventListener('click', enableReposition);
}

// ─── MODE SWITCHING ──────────────────────────────────────────
function switchMode(mode) {
  if (mode === currentMode) return;
  currentMode = mode;

  // Update tabs
  tabTutorial.classList.toggle('active', mode === 'tutorial');
  tabAnalysis.classList.toggle('active', mode === 'analysis');

  if (mode === 'analysis') {
    // Hide tutorial UI
    bodyPrompt.classList.add('hidden');
    scenarioPanel.classList.add('hidden');
    scenarioPanel.classList.remove('animate-in', 'animate-out');
    educationPanel.classList.add('hidden');
    educationPanel.classList.remove('animate-in', 'animate-out');
    if (bodyModel) bodyModel.visible = false;
    if (effectsGroup) effectsGroup.visible = false;
    stopCPR();
    stopNarration();
    clearBodyHighlight();

    // Show analysis UI
    analysisOverlay.classList.remove('hidden');
    analysisResults.classList.add('hidden');
    hudStatusText.textContent = 'AI ANALYSIS';
    hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> POINT CAMERA AT INJURY — TAP ANALYZE';
    hudInstruction.classList.add('alert');

    // Hide reposition button in analysis mode
    if (repositionBtn) repositionBtn.style.display = 'none';
  } else {
    // Hide analysis UI
    analysisOverlay.classList.add('hidden');
    analysisResults.classList.add('hidden');
    stopAnalysisNarration();

    // Restore tutorial UI
    if (bodyPlaced) {
      if (bodyModel) bodyModel.visible = true;
      if (effectsGroup) effectsGroup.visible = true;
      bodyPrompt.classList.remove('hidden');
      hudStatusText.textContent = 'AR ACTIVE';
      hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> TAP THE BODY TO BEGIN EMERGENCY TRAINING';
      hudInstruction.classList.add('alert');
    }
    if (repositionBtn) repositionBtn.style.display = '';
  }
}

tabTutorial.addEventListener('click', () => switchMode('tutorial'));
tabAnalysis.addEventListener('click', () => switchMode('analysis'));

// ─── ANALYSIS ACTIONS ─────────────────────────────────────────
async function runAnalysis() {
  if (isAnalyzing) return;

  const apiKey = getApiKey();
  if (!apiKey) {
    // Show API key dialog
    apikeyDialog.classList.remove('hidden');
    apikeyInput.value = '';
    apikeyInput.focus();
    return;
  }

  isAnalyzing = true;
  analyzeBtnText.textContent = '◎ ANALYZING...';
  analyzeBtn.classList.add('analyzing');
  analysisHint.textContent = 'PROCESSING IMAGE WITH AI...';
  hudStatusText.textContent = 'ANALYZING...';

  try {
    const base64 = captureFrame(cameraFeed);
    const result = await analyzeInjury(base64, apiKey);
    lastAnalysis = result;
    showAnalysisResults(result);
  } catch (err) {
    console.error('Analysis failed:', err);
    analysisHint.textContent = 'ANALYSIS FAILED — TAP TO RETRY';
    // If it's an auth error, prompt for key
    if (err.message && err.message.includes('401')) {
      apikeyDialog.classList.remove('hidden');
      apikeyInput.value = '';
      apikeyInput.focus();
    }
  } finally {
    isAnalyzing = false;
    analyzeBtnText.textContent = '◎ ANALYZE';
    analyzeBtn.classList.remove('analyzing');
    hudStatusText.textContent = 'AI ANALYSIS';
  }
}

function showAnalysisResults(result) {
  analysisResultTitle.textContent = result.injury || 'ANALYSIS COMPLETE';
  analysisResultSev.textContent = result.severity || '—';
  analysisResultSev.className = `severity-badge ${(result.severity || '').toLowerCase()}`;
  analysisResultDesc.textContent = result.description || '';

  // Determine icon color based on severity
  const sevColors = {
    'CRITICAL': '#ff2255',
    'URGENT': '#ff8800',
    'MODERATE': '#ffcc00',
    'MINOR': '#00ccff',
    'NONE': '#00ff88',
  };
  analysisResultIcon.style.color = sevColors[result.severity] || '#00ccff';

  // Steps
  analysisResultSteps.innerHTML = result.remedySteps.map(s => `<li>${s}</li>`).join('');

  // Warning
  analysisResultWarn.textContent = result.warning || 'Always seek professional medical help for serious injuries.';

  // Show panel
  analysisResults.classList.remove('hidden');
  analysisHint.textContent = '';
  hudInstruction.innerHTML = `<span class="pulse-icon" style="color:${sevColors[result.severity] || '#00ccff'}">⚕</span> ${result.injury || 'ANALYSIS COMPLETE'}`;

  // Auto-narrate the results so the user hears the diagnosis immediately
  narrateAnalysis(result);
}

function closeAnalysisResults() {
  analysisResults.classList.add('hidden');
  stopAnalysisNarration();
  lastAnalysis = null;
  analysisHint.textContent = 'POINT CAMERA AT AN INJURY AND TAP ANALYZE';
  hudInstruction.innerHTML = '<span class="pulse-icon blink">◉</span> POINT CAMERA AT INJURY — TAP ANALYZE';
}

analyzeBtn.addEventListener('click', runAnalysis);
analysisCloseBtn.addEventListener('click', closeAnalysisResults);

analysisNarrateBtn.addEventListener('click', () => {
  if (lastAnalysis) {
    narrateAnalysis(lastAnalysis);
  }
});

// API key dialog
apikeySave.addEventListener('click', () => {
  const key = apikeyInput.value.trim();
  if (key) {
    saveApiKey(key);
    apikeyDialog.classList.add('hidden');
    // Auto-run analysis after saving key
    runAnalysis();
  }
});

apikeyCancel.addEventListener('click', () => {
  apikeyDialog.classList.add('hidden');
});

// ─── INIT ─────────────────────────────────────────────────────
buildScenarioGrid();
initLoading();
