/**
 * The winged figure: one still, cut into two wings and a body, each with its own depth, so it can turn,
 * breathe and beat its wings in real time. Other poses are only a body: they share the wings and take turns.
 * Textures are in public/figure.
 */
import * as THREE from "three";
import { FrameGovernor, pickTier } from "./quality";
import { bodyFragment, bodyVertex, featherFragment, featherVertex, wingFragment, wingVertex } from "./shaders";
import { shotAt, type Pose, type Shot } from "./shots";

const EYE = 4.2;
/** The point of the still everything turns round: mid-body. */
const PIVOT = { x: 1.31, y: 0.83 };
const at = (x: number, y: number) => new THREE.Vector2(x - PIVOT.x, PIVOT.y - y);

/** Where each body sits on the still, in thousands of its pixels. */
const BODY: Record<Pose, { map: string; depth: string; size: [number, number]; at: [number, number] }> = {
  veil: { map: "body", depth: "depth", size: [1.184, 1.412], at: [0.784, 0.24] },
  gaze: { map: "pose-gaze", depth: "depth-gaze", size: [1.536, 1.512], at: [0.48, 0.14] },
  clasp: { map: "pose-clasp", depth: "depth-clasp", size: [1.536, 1.512], at: [0.48, 0.14] },
  open: { map: "pose-open", depth: "depth-open", size: [2.688, 1.512], at: [0, 0.14] },
  stand: { map: "pose-stand", depth: "depth-stand", size: [1.536, 1.512], at: [0.48, 0.14] },
};
/** seconds a change of pose takes */
const CHANGE = 1.15;

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

export interface FigureOptions {
  canvas: HTMLCanvasElement;
  ground: HTMLElement;
  still: boolean;
  onReady: () => void;
  onFail: () => void;
}

export function createFigure({ canvas, ground, still, onReady, onFail }: FigureOptions) {
  const tier = pickTier();
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !tier.low, premultipliedAlpha: true, powerPreference: "high-performance" });
  renderer.setClearColor(0, 0);
  const governor = new FrameGovernor(Math.min(devicePixelRatio, tier.maxDpr), Math.min(devicePixelRatio, tier.maxDpr));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 20);
  camera.position.z = EYE;
  const rig = new THREE.Group();
  scene.add(rig);

  const shared = {
    uTime: { value: 0 }, uYaw: { value: 0 }, uPitch: { value: 0 }, uFade: { value: 0 }, uAspect: { value: 1 },
    uPointer: { value: new THREE.Vector2(9, 9) }, uPointerOn: { value: 0 },
    uBeat: { value: 0 }, uBeatAmp: { value: 0 }, uFold: { value: 1.1 }, uWave: { value: -1 }, uWaveGain: { value: 0 }, uGust: { value: 0 },
  };
  const trash: { dispose(): void }[] = [renderer];
  const material = (vertexShader: string, fragmentShader: string, own: Record<string, THREE.IUniform>) => {
    const m = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: { ...shared, ...own }, transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    trash.push(m);
    return m;
  };
  const add = (geometry: THREE.BufferGeometry, m: THREE.Material, order: number, parent: THREE.Object3D = rig) => {
    const mesh = new THREE.Mesh(geometry, m);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    parent.add(mesh);
    trash.push(geometry);
    return mesh;
  };

  let dead = false;
  let ready = false;
  let raf = 0;

  const loader = new THREE.TextureLoader();
  const load = async (name: string) => {
    const t = await loader.loadAsync(`/figure/${name}.webp`);
    if (dead) return t.dispose(), t;
    t.colorSpace = THREE.NoColorSpace;
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    trash.push(t);
    return t;
  };

  const bodies = new Map<Pose, { mesh: THREE.Mesh; gone: THREE.IUniform<number>; turn: THREE.IUniform<number> }>();
  const addBody = (pose: Pose, map: THREE.Texture, depth: THREE.Texture) => {
    const b = BODY[pose];
    const gone = { value: 0 };
    const turn = { value: 0 };
    const mesh = add(new THREE.PlaneGeometry(1, 1, 150, 180), material(bodyVertex, bodyFragment, { uMap: { value: map }, uDepth: { value: depth }, uSize: { value: new THREE.Vector2(...b.size) }, uOrigin: { value: at(...b.at) }, uGone: gone, uTurn: turn }), 2);
    bodies.set(pose, { mesh, gone, turn });
    return mesh;
  };
  let pose: Pose = "veil";
  let from: Pose | null = null;
  let change = 1;

  Promise.all(["wingl", "wingr", "body", "depth", "feather"].map(load))
    .then(([wingl, wingr, body, depth, feather]) => {
      if (dead) return;
      const wing = () => new THREE.PlaneGeometry(1, 1, 72, 96);
      add(wing(), material(wingVertex, wingFragment, { uMap: { value: wingl }, uSize: { value: new THREE.Vector2(1.216, 1.652) }, uOrigin: { value: at(0, 0) }, uHinge: { value: at(1.12, 0.98) }, uSide: { value: -1 } }), 1);
      add(wing(), material(wingVertex, wingFragment, { uMap: { value: wingr }, uSize: { value: new THREE.Vector2(1.216, 1.652) }, uOrigin: { value: at(1.472, 0) }, uHinge: { value: at(1.6, 0.98) }, uSide: { value: 1 } }), 1);
      addBody("veil", body!, depth!);

      if (!still) {
        const n = tier.low ? 9 : 16;
        let seed = 11;
        const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        for (const front of [false, true]) {
          const g = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1, 2, 8) as unknown as THREE.InstancedBufferGeometry);
          const count = front ? Math.round(n * 0.35) : n;
          g.instanceCount = count;
          g.setAttribute("aSeat", new THREE.InstancedBufferAttribute(new Float32Array(Array.from({ length: count }, () => [rnd() * 2 - 1, 0, front ? 0.5 + rnd() * 0.5 : -0.6 * rnd()]).flat()), 3));
          g.setAttribute("aRand", new THREE.InstancedBufferAttribute(new Float32Array(Array.from({ length: count * 4 }, rnd)), 4));
          add(g, material(featherVertex, featherFragment, { uMap: { value: feather } }), front ? 3 : 0, scene);
        }
      }
      ready = true;
      onReady();
      // the other poses follow once the first one stands; until one is here, the figure keeps the pose it has
      void (async () => {
        for (const p of ["gaze", "clasp", "open", "stand"] as Pose[]) {
          const [m, d] = await Promise.all([load(BODY[p].map), load(BODY[p].depth)]);
          if (dead) return;
          addBody(p, m, d).visible = false;
          renderer.initTexture(m);
        }
      })().catch(() => {});
    })
    .catch(() => !dead && onFail());

  const lost = (e: Event) => {
    e.preventDefault();
    onFail();
  };
  canvas.addEventListener("webglcontextlost", lost);

  const pointer = { x: 0, y: 0, on: 0 };
  const move = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    pointer.x = (e.clientX / innerWidth) * 2 - 1;
    pointer.y = 1 - (e.clientY / innerHeight) * 2;
    pointer.on = 1;
  };
  const leave = () => void (pointer.on = 0);
  if (!still) addEventListener("pointermove", move, { passive: true });
  document.documentElement.addEventListener("pointerleave", leave);

  let width = 0;
  let height = 0;
  const resize = () => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    renderer.setPixelRatio(governor.dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    shared.uAspect.value = camera.aspect;
  };
  const watch = new ResizeObserver(resize);
  watch.observe(canvas);
  resize();

  const marks = [...document.querySelectorAll<HTMLElement>("[data-shot]")];
  const goal: Shot = { x: 0, y: 0, h: 1, yaw: 0, pitch: 0, ground: 217 };
  const view: Shot = { ...goal };
  let started = 0;
  let first = true;
  let last = performance.now();
  let scroll = scrollY;
  let energy = 0;
  let waveAt = 0;
  /** height of the view at the plane of the still */
  const frame = 2 * EYE * Math.tan((camera.fov * Math.PI) / 360);

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    const raw = (now - last) / 1000;
    const dt = Math.min(raw, 0.05);
    last = now;
    if (!marks.length || !ready) return;
    const want = shotAt(marks, width / height, goal);
    if (!want) return void (scroll = scrollY);
    if (change < 1) change = still ? 1 : Math.min(change + dt / CHANGE, 1);
    else if (want !== pose && bodies.has(want)) {
      from = pose;
      pose = want;
      change = still ? 1 : 0;
    }
    for (const [name, b] of bodies) {
      b.mesh.visible = name === pose || (name === from && change < 1);
      b.turn.value = name === pose ? 1 : 0;
      b.gone.value = change >= 1 ? 0 : name === pose ? 1 - change : change;
    }
    const stir = change < 1 ? Math.sin(change * Math.PI) : 0;

    if (!started) started = now;
    const age = still ? 99 : (now - started) / 1000;
    const rate = still ? 1e3 : 7;
    for (const k of Object.keys(view) as (keyof Shot)[]) view[k] = first ? goal[k] : damp(view[k], goal[k], rate, dt);
    first = false;

    const speed = Math.abs(scrollY - scroll) / Math.max(dt, 0.008) / innerHeight;
    scroll = scrollY;
    energy = damp(energy, still ? 0 : Math.min(speed * 0.55, 1), speed * 0.55 > energy ? 6 : 1.6, dt);

    const u = shared;
    const open = 1 - Math.pow(1 - Math.min(Math.max(age - 0.15, 0) / 2.4, 1), 4);
    u.uFade.value = Math.min(age / 0.9, 1);
    u.uFold.value = (1 - open) * 1.15 + energy * 0.05;
    if (!still) {
      u.uTime.value += dt;
      u.uBeat.value += dt * (1.05 + energy * 4.2 + stir * 3);
    }
    u.uBeatAmp.value = still ? 0 : 0.03 + energy * 0.085 + stir * 0.05 + (1 - open) * 0.06;
    u.uGust.value = damp(u.uGust.value, energy, 2, dt);

    // a wave of gold every few seconds, sooner when the page moves
    waveAt += still ? 0 : dt * (1 + energy * 1.2);
    const cycle = waveAt % 6.5;
    u.uWave.value = -0.25 + cycle * 0.5;
    u.uWaveGain.value = still ? 0 : 0.85;

    u.uPointer.value.set(damp(u.uPointer.value.x > 5 ? pointer.x : u.uPointer.value.x, pointer.x, 9, dt), damp(u.uPointer.value.y > 5 ? pointer.y : u.uPointer.value.y, pointer.y, 9, dt));
    u.uPointerOn.value = damp(u.uPointerOn.value, pointer.on, 4, dt);

    const yaw = view.yaw + u.uPointer.value.x * 0.05 * u.uPointerOn.value;
    const pitch = view.pitch - u.uPointer.value.y * 0.025 * u.uPointerOn.value;
    u.uYaw.value = yaw;
    u.uPitch.value = pitch;
    const scale = (frame / view.h) * (1 + (1 - open) * 0.06);
    rig.rotation.set(pitch, yaw, 0);
    rig.scale.setScalar(scale);
    rig.position.set(-(view.x - PIVOT.x) * scale, (view.y - PIVOT.y) * scale - (1 - open) * 0.05, 0);

    const g = Math.round(view.ground);
    const css = `rgb(${g} ${g} ${g - 1})`;
    if (ground.style.backgroundColor !== css) ground.style.backgroundColor = css;
    renderer.render(scene, camera);
    if (governor.tick(raw) !== null) resize();
  };
  raf = requestAnimationFrame(tick);

  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    watch.disconnect();
    removeEventListener("pointermove", move);
    document.documentElement.removeEventListener("pointerleave", leave);
    canvas.removeEventListener("webglcontextlost", lost);
    trash.reverse().forEach((t) => t.dispose());
  };
}
