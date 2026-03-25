import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/* ═══════════════════════════════════════════════════════════════
   Load a real GLTF human body model, apply holographic material,
   add wireframe + glow layers.
   ═══════════════════════════════════════════════════════════════ */

const holoMat = new THREE.MeshPhongMaterial({
  color: 0x00aaff,
  emissive: 0x004488,
  emissiveIntensity: 0.6,
  transparent: true,
  opacity: 0.32,
  side: THREE.DoubleSide,
  depthWrite: false,
  shininess: 80,
  flatShading: true,
});

const wireMat = new THREE.MeshBasicMaterial({
  color: 0x00ddff,
  wireframe: true,
  transparent: true,
  opacity: 0.08,
});

/**
 * Loads the GLTF human model and returns a Group with holographic materials.
 * Returns a Promise<THREE.Group>.
 */
export async function loadBodyModel() {
  const loader = new GLTFLoader();

  const gltf = await new Promise((resolve, reject) => {
    loader.load('/scene.gltf', resolve, undefined, reject);
  });

  const group = new THREE.Group();
  const modelScene = gltf.scene;

  // Compute the model's bounding box to normalize its size
  const box = new THREE.Box3().setFromObject(modelScene);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  // The model's height axis is Z (from the GLTF); scale to ~1.8 units
  const targetHeight = 1.8;
  const modelHeight = Math.max(size.x, size.y, size.z);
  const scale = targetHeight / modelHeight;

  // Apply holographic material to every mesh in the loaded model
  modelScene.traverse((child) => {
    if (child.isMesh) {
      child.material = holoMat;
      child.castShadow = false;
      child.receiveShadow = false;
    }
  });

  // Scale and center
  modelScene.scale.setScalar(scale);
  modelScene.position.set(
    -center.x * scale,
    -center.y * scale,
    -box.min.z * scale
  );

  const bodyWrapper = new THREE.Group();
  bodyWrapper.add(modelScene);
  bodyWrapper.name = 'bodyMain';
  group.add(bodyWrapper);

  // Wireframe clone
  const wireClone = modelScene.clone(true);
  wireClone.traverse((child) => {
    if (child.isMesh) child.material = wireMat;
  });
  wireClone.scale.copy(modelScene.scale);
  wireClone.position.copy(modelScene.position);
  group.add(wireClone);

  // Lay the body down on the floor + rotate 90° on Z so it faces sideways
  group.rotation.x = -Math.PI / 2;
  group.rotation.z = Math.PI / 2;
  // Position at origin — WebXR hit-test places it on the surface
  group.position.y = 0;

  return group;
}

/* ═══════════════════════════════════════════════════════════════
   Holographic effects — rings, grid, particles
   ═══════════════════════════════════════════════════════════════ */
export function createHolographicEffects() {
  const group = new THREE.Group();

  const grid = new THREE.GridHelper(3.5, 12, 0x004466, 0x002233);
  grid.position.y = 0;
  grid.material.transparent = true;
  grid.material.opacity = 0.25;
  group.add(grid);

  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x00ccff, transparent: true, opacity: 0.25, side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 0.84, 24), ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.01;
  ring.name = 'scanRing';
  group.add(ring);

  const ring2 = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.08, 24), ringMat.clone());
  ring2.rotation.x = -Math.PI / 2;
  ring2.position.y = 0.01;
  ring2.name = 'scanRing2';
  ring2.material.opacity = 0.12;
  group.add(ring2);

  const N = 25;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N * 3; i += 3) {
    pos[i]     = (Math.random() - 0.5) * 2.5;
    pos[i + 1] = Math.random() * 1.2;
    pos[i + 2] = (Math.random() - 0.5) * 2.5;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({
    color: 0x00ccff, size: 0.012, transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  particles.name = 'particles';
  group.add(particles);

  return group;
}

/* ═══════════════════════════════════════════════════════════════
   Animation — cached refs
   ═══════════════════════════════════════════════════════════════ */
let _fxRefs = null;

export function animateEffects(effectsGroup, time) {
  if (!_fxRefs) {
    _fxRefs = {
      r1: effectsGroup.getObjectByName('scanRing'),
      r2: effectsGroup.getObjectByName('scanRing2'),
      p:  effectsGroup.getObjectByName('particles'),
    };
  }
  const { r1, r2, p } = _fxRefs;
  if (r1) { const s = 1 + Math.sin(time * 2) * 0.1; r1.scale.set(s, s, 1); r1.material.opacity = 0.2 + Math.sin(time * 3) * 0.08; }
  if (r2) { const s = 1 + Math.cos(time * 1.5) * 0.08; r2.scale.set(s, s, 1); r2.rotation.z = time * 0.3; }
  if (p) {
    p.rotation.y = time * 0.12;
    const arr = p.geometry.attributes.position.array;
    for (let i = 1; i < arr.length; i += 3) {
      arr[i] += Math.sin(time * 0.8 + i) * 0.0008;
      if (arr[i] > 1.5) arr[i] = 0;
    }
    p.geometry.attributes.position.needsUpdate = true;
  }
}

let _bodyMat = null;

export function animateBody(bodyGroup, time) {
  if (!_bodyMat) {
    bodyGroup.traverse((child) => {
      if (child.isMesh && child.material === holoMat) {
        _bodyMat = child.material;
      }
    });
  }
  if (_bodyMat) {
    _bodyMat.opacity = 0.28 + Math.sin(time * 2) * 0.06;
    _bodyMat.emissiveIntensity = 0.5 + Math.sin(time * 3) * 0.25;
  }
  // Gentle hover only (Y offset managed by placement)
  if (bodyGroup.userData.baseY != null) {
    bodyGroup.position.y = bodyGroup.userData.baseY + Math.sin(time * 1.5) * 0.015;
  }
}

/* ═══════════════════════════════════════════════════════════════
   Body Highlighting — tint the actual body mesh in scenario color
   ═══════════════════════════════════════════════════════════════ */
const _defaultColor    = new THREE.Color(0x00aaff);
const _defaultEmissive = new THREE.Color(0x004488);
const _defaultWireColor = new THREE.Color(0x00ddff);
let _isHighlighted = false;
let _highlightColor = new THREE.Color();

export function highlightBody(color) {
  const col = new THREE.Color(color);
  _highlightColor.copy(col);
  _isHighlighted = true;

  // Tint the body material
  holoMat.color.copy(col);
  holoMat.emissive.copy(col).multiplyScalar(0.5);
  holoMat.opacity = 0.45;
  holoMat.emissiveIntensity = 1.0;

  // Tint the wireframe
  wireMat.color.copy(col);
  wireMat.opacity = 0.18;
}

export function clearBodyHighlight() {
  _isHighlighted = false;

  // Restore defaults
  holoMat.color.copy(_defaultColor);
  holoMat.emissive.copy(_defaultEmissive);
  holoMat.opacity = 0.32;
  holoMat.emissiveIntensity = 0.6;

  wireMat.color.copy(_defaultWireColor);
  wireMat.opacity = 0.08;
}

export function animateHighlight(time) {
  if (!_isHighlighted) return;
  const pulse = Math.sin(time * 3) * 0.5 + 0.5; // 0..1
  holoMat.opacity = 0.35 + pulse * 0.18;
  holoMat.emissiveIntensity = 0.8 + pulse * 0.6;
  wireMat.opacity = 0.12 + pulse * 0.10;
}
