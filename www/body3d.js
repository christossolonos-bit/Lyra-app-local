// Lyra in 3D, all of her (0.2.1): Microsoft Rocketbox Female_Adult_01 (MIT licence), standing, with a moving face.
// Her mouth follows what she's saying (app.js calls lyraBody.mouth with rest / small / ah / ee / oo), she blinks,
// breathes and sways a little. Only loaded when "3D Lyra" is chosen in Settings; draws at most 30 frames a second
// and nothing while the app is hidden, so it's light on the battery.
import * as THREE from 'three';
import { GLTFLoader } from './lib/addons/loaders/GLTFLoader.js';

const holder = document.getElementById('body3d');
const canvas = document.createElement('canvas');
holder.appendChild(canvas);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 30);
scene.add(new THREE.HemisphereLight('#eef6ff', '#4a3a30', 1.6));
const key = new THREE.DirectionalLight('#fff3e6', 2.4); key.position.set(1.2, 2.5, 3); scene.add(key);
const rim = new THREE.DirectionalLight('#9fe8ff', 1.2); rim.position.set(-2, 2, -2.5); scene.add(rim);

// She's a hologram (as on Lyra Radio and her PC hologram): her own shading becomes cyan light, with a glowing
// edge, scanlines and a faint flicker. Solid, not see-through (the owner asked: "hard, not see-through").
const U = { uTime: { value: 0 }, uCyan: { value: new THREE.Color('#3fe0ff') } };
function hologram(mat, edges) {
  if (edges) mat.alphaTest = 0.35; // eyelashes and hair edges: cut-outs
  mat.side = THREE.DoubleSide;
  mat.transparent = false;
  mat.blending = THREE.NormalBlending;
  mat.depthWrite = true;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = 'uniform float uTime; uniform vec3 uCyan;\n' + sh.fragmentShader.replace('#include <dithering_fragment>', `#include <dithering_fragment>
      float l = dot(gl_FragColor.rgb, vec3(.3, .59, .11));
      float fr = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.2);
      float scan = 0.82 + 0.18 * sin(gl_FragCoord.y * 1.4 - uTime * 6.0);
      float band = 0.9 + 0.1 * smoothstep(0.96, 1.0, sin(gl_FragCoord.y * 0.018 - uTime * 1.3));
      float flick = 0.96 + 0.04 * sin(uTime * 37.0);
      vec3 c = uCyan * (0.14 + 1.6 * pow(clamp(l * 1.4, 0.0, 1.5), 1.1));
      c = mix(c, vec3(0.85, 1.0, 1.0), smoothstep(0.7, 1.1, l) * 0.3);
      c += uCyan * fr * 0.9;
      gl_FragColor = vec4(c * scan * band * flick * 1.1,${edges ? 'gl_FragColor.a' : '1.0'});`);
  };
  mat.customProgramCacheKey = () => (edges ? 'holo-edge' : 'holo');
  mat.needsUpdate = true;
}

let model, ready = false;
const bones = {}, rest = new Map(), morphs = new Map();
const B = (n) => bones[n] || bones[n.replace(/ /g, '_')];
function setMorph(name, w) { for (const { mesh, i } of morphs.get(name) || []) mesh.morphTargetInfluences[i] = w; }

new GLTFLoader().load('face3d/lyra-3d.glb', (g) => {
  model = g.scene;
  model.traverse((o) => {
    if (o.isBone) { bones[o.name] = o; rest.set(o, o.quaternion.clone()); }
    if (!o.isMesh) return;
    o.frustumCulled = false;
    for (const m of [].concat(o.material)) hologram(m, /opacity|hair/i.test(m.name));
    if (o.morphTargetDictionary) for (const [n, i] of Object.entries(o.morphTargetDictionary)) (morphs.get(n) || morphs.set(n, []).get(n)).push({ mesh: o, i });
  });
  scene.add(model);
  model.updateMatrixWorld(true);
  // she comes in a T pose: arms down along her sides, aimed in world space
  const box0 = new THREE.Box3().setFromObject(model);
  const fwd = facing();
  for (const [arm, fore, side] of [['Bip01_L_UpperArm', 'Bip01_L_Forearm', 1], ['Bip01_R_UpperArm', 'Bip01_R_Forearm', -1]]) {
    const a = B(arm), f = B(fore);
    if (!a || !f) continue;
    const out = a.getWorldPosition(new THREE.Vector3()).sub(model.getWorldPosition(new THREE.Vector3())).setY(0).normalize();
    aim(a, f, new THREE.Vector3(0, -1, 0).addScaledVector(out, 0.17).addScaledVector(fwd, 0.05));
    // forearms a touch bent, hands relaxed
    const hand = B(fore.replace('Forearm', 'Hand'));
    if (hand) aim(f, hand, new THREE.Vector3(0, -1, 0).addScaledVector(out, 0.1).addScaledVector(fwd, 0.2));
  }
  model.updateMatrixWorld(true);
  frame(box0);
  ready = true;
  holder.classList.add('ready');
}, undefined, (e) => { holder.classList.add('failed'); console.warn('3d body', e); });

// which way she faces: from her head bone towards the front of her face (eyes are in front of the head)
function facing() {
  const head = B('Bip01_Head'), eye = B('Bip01_LEye') || B('Bip01_L_Eye') || B('Bip01_HeadNub');
  if (head && eye && eye !== B('Bip01_HeadNub')) {
    const d = eye.getWorldPosition(new THREE.Vector3()).sub(head.getWorldPosition(new THREE.Vector3())).setY(0);
    if (d.lengthSq() > 1e-6) return d.normalize();
  }
  return new THREE.Vector3(0, 0, 1);
}

function aim(bone, child, dir) {
  const from = child.getWorldPosition(new THREE.Vector3()).sub(bone.getWorldPosition(new THREE.Vector3())).normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(from, dir.clone().normalize());
  const world = bone.getWorldQuaternion(new THREE.Quaternion());
  const parent = bone.parent.getWorldQuaternion(new THREE.Quaternion());
  bone.quaternion.copy(parent.invert().multiply(turn.multiply(world)));
  bone.updateMatrixWorld(true);
  rest.set(bone, bone.quaternion.clone());
}

// all of her, head to toe, from the front, with a little room around her
let target = new THREE.Vector3(), dist = 3;
function frame(box0) {
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
  const fwd = facing();
  const vfov = THREE.MathUtils.degToRad(camera.fov);
  const fitH = (size.y * 1.03) / 2 / Math.tan(vfov / 2);
  const fitW = (Math.max(size.x, size.z) * 1.15) / 2 / Math.tan(vfov / 2) / Math.max(0.3, camera.aspect);
  dist = Math.max(fitH, fitW);
  target.copy(centre);
  camera.position.copy(centre).addScaledVector(fwd, dist).add(new THREE.Vector3(0, size.y * 0.04, 0));
  camera.lookAt(target);
}

function resize() {
  const w = holder.clientWidth, h = holder.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  if (ready) frame();
}
new ResizeObserver(resize).observe(holder);

// ---- her mouth: the app's five shapes, blended smoothly into the model's visemes ----
const SHAPES = {
  rest: {},
  small: { AA_VI_08_nn: 0.45, AK_25_JawOpen: 0.08 },
  ah: { AA_VI_10_aa: 0.85, AK_25_JawOpen: 0.15 },
  ee: { AA_VI_11_E: 0.55, AA_VI_12_I: 0.45 },
  oo: { AA_VI_13_O: 0.6, AA_VI_14_U: 0.5 },
};
const MOUTH_KEYS = [...new Set(Object.values(SHAPES).flatMap(Object.keys))];
let mouthTarget = {}, mouthNow = {};

// ---- life: breathing, a gentle sway, blinks, a soft smile ----
let blinkAt = 2, blinkT = -1, last = 0, t = 0;
function tick(now) {
  requestAnimationFrame(tick);
  if (!ready || document.hidden || holder.offsetParent === null) return;
  if (now - last < 33) return; // 30 frames a second is plenty
  const dt = Math.min(0.1, (now - last) / 1000); last = now; t += dt;
  U.uTime.value = t;
  // mouth
  for (const k of MOUTH_KEYS) {
    const goal = mouthTarget[k] || 0;
    mouthNow[k] = (mouthNow[k] || 0) + (goal - (mouthNow[k] || 0)) * Math.min(1, dt * 18);
    setMorph(k, mouthNow[k]);
  }
  setMorph('AK_44_MouthSmileLeft', 0.18); setMorph('AK_45_MouthSmileRight', 0.18);
  // blinks every 2 to 6 seconds
  if (t > blinkAt) { blinkT = 0; blinkAt = t + 2 + Math.random() * 4; }
  if (blinkT >= 0) {
    blinkT += dt; const b = blinkT < 0.08 ? blinkT / 0.08 : blinkT < 0.18 ? 1 - (blinkT - 0.08) / 0.1 : 0;
    setMorph('AK_09_EyeBlinkLeft', b); setMorph('AK_10_EyeBlinkRight', b);
    if (blinkT > 0.18) blinkT = -1;
  }
  // breathing and sway (small turns on top of her rest pose)
  const sway = (bone, x, y, z) => { const b = B(bone); if (!b) return; b.quaternion.copy(rest.get(b)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z))); };
  sway('Bip01_Spine1', Math.sin(t * 1.1) * 0.012, Math.sin(t * 0.35) * 0.02, Math.sin(t * 0.5) * 0.01);
  const talking = Object.values(mouthTarget).some((v) => v > 0);
  sway('Bip01_Head', Math.sin(t * 0.7) * 0.03 + (talking ? Math.sin(t * 3.1) * 0.015 : 0), Math.sin(t * 0.43) * 0.06, Math.sin(t * 0.31) * 0.02);
  renderer.render(scene, camera);
}
requestAnimationFrame(tick);

window.lyraBody = {
  mouth(shape) { mouthTarget = SHAPES[shape] || {}; },
  get ready() { return ready; },
  // for checking: the face shapes she has and how far each is moved right now
  weights() { const o = {}; for (const [n, list] of morphs) o[n] = +list[0].mesh.morphTargetInfluences[list[0].i].toFixed(2); return o; },
};
