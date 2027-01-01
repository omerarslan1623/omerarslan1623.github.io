// Sanal Deney Masası: 3D görünüm
// Breadboard'daki devreyi three.js ile 3 boyutlu çizer. Devre değiştikçe kendini yeniler.
// Dünya koordinatları breadboard SVG'siyle aynıdır: x sağa, z aşağıya (izleyiciye doğru), y yukarı.
import * as THREE from './three.module.min.js';
import { OrbitControls } from './OrbitControls.js';
import { solveWires, solveCables, WIRE_R, COLLAR_TOP } from './wirephys.js';

let V = null;

export function open(B) {
  if (!V) V = init(B);
  V.show();
  window.SDM3D = V;
}

function init(B) {
  const host = document.getElementById('v3d');
  const cv = host.querySelector('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
  const PR = Math.min(window.devicePixelRatio || 1, 2); // tam çözünürlük; zorlanan telefonda hareket sırasında düşebilir (pace)
  renderer.setPixelRatio(PR);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // gölge sadece bir şey yer değiştirince yeniden hesaplanır (shade)
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0d2436');
  scene.fog = new THREE.Fog('#0d2436', 2500, 7000);

  const cam = new THREE.PerspectiveCamera(40, 1, 12, 9000); // near çok küçük olursa uzaktan bakınca tahta yüzeyi titreşir
  const ctl = new OrbitControls(cam, cv);
  ctl.enableDamping = true;
  ctl.dampingFactor = 0.08;
  ctl.maxPolarAngle = Math.PI * 0.48;
  ctl.minDistance = 60;
  ctl.maxDistance = 4000;
  ctl.screenSpacePanning = true;
  ctl.autoRotateSpeed = 1.2;

  scene.add(new THREE.HemisphereLight('#e8f3ff', '#123047', 1.6));
  const sun = new THREE.DirectionalLight('#ffffff', 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  // masa örtüsü
  const table = new THREE.Mesh(
    new THREE.PlaneGeometry(9000, 9000),
    new THREE.MeshStandardMaterial({ color: '#1a4562', roughness: 0.95, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 })
  );
  table.rotation.x = -Math.PI / 2;
  table.position.y = -16;
  // Gölge hesabı pahalı ve ekranın çoğu boş masa: örtü gölgesiz çizilir, gölge düşen yerlere aynı renkte gölgeli
  // parçalar (floorSh, bkz. floorShadow) konur. Çizim sırası: önce parçalar, sonra tahta, en son masa;
  // böylece üstü kapalı yerler boşuna boyanmaz.
  table.renderOrder = 3;
  const floorSh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: '#1a4562', roughness: 0.95 }));
  floorSh.receiveShadow = true; floorSh.renderOrder = 2; floorSh.frustumCulled = false;
  scene.add(table, floorSh);

  const boardG = new THREE.Group();
  const partsG = new THREE.Group();
  scene.add(boardG, partsG);

  const st = { cols: -1, sig: '', dirty: true, last: 0, open: false, raf: 0, smoke: [], spin: [], danger: [], tween: null, wires: [], obs: [], wireKey: '', wirePts: null, frames: 0, hot: new Set(), floor: true };
  // Sahne sadece görüntü değişebilecekken çizilir: durağan masada telefon ısınmasın, pil gitmesin.
  // need(n): en az n kare daha çiz. shade(): gölgeyi de yenile (bir nesne eklendi, kalktı ya da yer değiştirdi).
  // Sürekli hareketler (akış, duman, uyarı halkası, kamera, osiloskop) loop içinde ayrıca yakalanır.
  const need = (n = 2) => { st.frames = Math.max(st.frames, n); };
  // g: hangi grup değişti ('parts' ya da 'trays'); o grubun birleştirilmiş çizimi bozulur, ortalık durulunca yeniden birleştirilir
  const shade = (g) => { renderer.shadowMap.needsUpdate = true; st.floor = true; if (g) loose(g); need(); };
  ctl.addEventListener('change', () => need());

  // ---------- yardımcılar ----------
  const mats = new Map();
  function mat(color, o = {}) {
    const k = color + JSON.stringify(o);
    if (!mats.has(k)) mats.set(k, new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0, ...o }));
    return mats.get(k);
  }
  const METAL = mat('#c3c8ce', { metalness: 0.85, roughness: 0.3 });
  const texCache = new Map();

  const P = (r, c, y = 0) => new THREE.Vector3(B.hx(c), y, B.hy(r));

  function mesh(geo, m, shadow = true) {
    const o = new THREE.Mesh(geo, m);
    o.castShadow = shadow;
    o.receiveShadow = true;
    return o;
  }
  function tube(pts, radius, m, tension = 0.5) {
    const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', tension);
    return mesh(new THREE.TubeGeometry(curve, Math.max(12, pts.length * 10), radius, 8, false), m);
  }
  // bir silindiri/kapsülü a'dan b'ye uzanacak şekilde döndür
  function alongDir(o, dir) {
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    return o;
  }
  function canvasTex(w, h, draw, key) {
    if (key && texCache.has(key)) return texCache.get(key);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    if (key) texCache.set(key, t);
    return t;
  }
  function label(text, bg, fg = '#fff', size = 14) {
    const key = 'lbl|' + text + bg + fg;
    const tex = canvasTex(Math.max(64, text.length * 30 + 28), 64, (g, w, h) => {
      g.fillStyle = bg;
      roundRect(g, 2, 6, w - 4, h - 12, 12); g.fill();
      g.fillStyle = fg;
      g.font = '800 38px Archivo, system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(text, w / 2, h / 2 + 2);
    }, key);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: true }));
    const asp = tex.image.width / tex.image.height;
    sp.scale.set(size * asp, size, 1);
    return sp;
  }
  function roundRect(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  const glowTex = canvasTex(128, 128, (g) => {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  }, 'glow');
  const smokeTex = canvasTex(64, 64, (g) => {
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(150,150,150,.9)'); gr.addColorStop(1, 'rgba(150,150,150,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  }, 'smoke');
  function glow(color, pos, size, strength) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color, blending: THREE.AdditiveBlending, transparent: true, opacity: strength, depthWrite: false }));
    sp.position.copy(pos); sp.scale.set(size, size, 1);
    return sp;
  }
  function addSmoke(pos) {
    for (let i = 0; i < 3; i++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false }));
      sp.userData = { base: pos.clone(), ph: i / 3 };
      partsG.add(sp); st.smoke.push(sp);
    }
  }
  const SELMAT = new THREE.MeshBasicMaterial({ color: '#ffd34d', transparent: true, opacity: 0.95, depthTest: false });
  function addSel(pos, r) {
    const ring = mesh(new THREE.TorusGeometry(r, 1.8, 8, 40), SELMAT, false);
    ring.rotation.x = -Math.PI / 2; ring.position.copy(pos); ring.renderOrder = 9;
    partsG.add(ring);
  }
  function addDanger(pos, r) {
    const ring = mesh(new THREE.TorusGeometry(r, 2.2, 8, 40), new THREE.MeshBasicMaterial({ color: '#ff3b1f', transparent: true }), false);
    ring.rotation.x = -Math.PI / 2; ring.position.copy(pos);
    partsG.add(ring); st.danger.push(ring);
  }

  // ---------- breadboard ----------
  function buildBoard() {
    shade('board');
    boardG.clear();
    const W = B.BW(), H = 348;
    const side = mat('#dcd7c8', { roughness: 0.8 });
    // gövdenin üst yüzü çizilmez: delikli yüzeyin hemen altında kaldığı için uzaktan bakınca onun önüne geçebiliyordu
    const bodyGeo = new THREE.BoxGeometry(W, 14, H);
    bodyGeo.setIndex([...bodyGeo.index.array].filter((_, i) => i < 12 || i > 17)); bodyGeo.clearGroups();
    const body = mesh(bodyGeo, side);
    body.position.set(W / 2, -7.05, H / 2);
    boardG.add(body);
    const k = 3;
    const tex = canvasTex(Math.round(W * k), H * k, (g) => {
      g.scale(k, k);
      g.fillStyle = '#f5f3ec'; g.fillRect(0, 0, W, H);
      const ra = (y, c) => { g.strokeStyle = c; g.lineWidth = 2; g.beginPath(); g.moveTo(20, y); g.lineTo(W - 20, y); g.stroke(); };
      ra(8, '#d6403a'); ra(52, '#2f6fd6'); ra(296, '#d6403a'); ra(340, '#2f6fd6');
      g.fillStyle = '#d9d4c5'; g.fillRect(14, 170, W - 28, 8);
      g.textAlign = 'center';
      [[0, '+', '#d6403a'], [1, '−', '#2f6fd6'], [12, '+', '#d6403a'], [13, '−', '#2f6fd6']].forEach(([r, t, c]) => {
        g.fillStyle = c; g.font = '800 12px Archivo, sans-serif';
        g.fillText(t, 9, B.hy(r) + 4); g.fillText(t, W - 9, B.hy(r) + 4);
      });
      g.fillStyle = '#9b968a'; g.font = '10px Archivo, sans-serif';
      'abcdefghij'.split('').forEach((l, i) => g.fillText(l, 13, B.hy(i + 2) + 4));
      g.font = '9px Archivo, sans-serif';
      const cols = B.cols();
      for (let c = 0; c < cols; c++) if (c === 0 || (c + 1) % 5 === 0) g.fillText(String(c + 1), B.hx(c), B.hy(2) - 12);
      for (let r = 0; r < 14; r++) for (let c = 0; c < cols; c++) {
        g.fillStyle = '#d8d4c8'; g.fillRect(B.hx(c) - 4.5, B.hy(r) - 4.5, 9, 9);
        g.fillStyle = '#2c2c2c'; g.fillRect(B.hx(c) - 3.5, B.hy(r) - 3.5, 7, 7);
      }
    }, 'board' + W);
    const top = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4 }));
    top.rotation.x = -Math.PI / 2;
    top.position.set(W / 2, 0.02, H / 2);
    top.receiveShadow = true;
    boardG.add(top);
    // orta kanal oyuğu
    const ch = mesh(new THREE.BoxGeometry(W - 28, 1, 8), mat('#cfc9b8'), false);
    ch.position.set(W / 2, -0.4, 174);
    boardG.add(ch);

    const T = center();
    sun.position.set(T.x - W * 0.35, 900, T.z + 650);
    sun.target.position.copy(T);
    fitSun();
  }
  // Gölge haritası yalnızca masadaki eşyaların bulunduğu alanı kaplar: aynı harita küçük alana yayılınca gölge kenarları
  // kare kare görünmez. Kutu ışığın bakış yönünde ölçülür, böylece bir gölge ile onu düşüren nesne hep birlikte içeride kalır.
  function fitSun() {
    const b = layout().box, sc = sun.shadow.camera, M = new THREE.Matrix4(), q = new THREE.Vector3(), pad = 40;
    M.lookAt(sun.position, sun.target.position, new THREE.Vector3(0, 1, 0)).setPosition(sun.position).invert();
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    const add = (v) => { q.copy(v).applyMatrix4(M); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); };
    for (const h of [MY, 90]) {
      for (const u of [b.u0, b.u1]) for (const v of [b.v0, b.v1]) add(L(u, v, h));
      for (const x of [0, B.BW()]) for (const z of [0, 348]) add(new THREE.Vector3(x, h, z));
    }
    sc.left = x0 - pad; sc.right = x1 + pad; sc.bottom = y0 - pad; sc.top = y1 + pad; sc.near = 10; sc.far = 3600;
    sc.updateProjectionMatrix();
  }
  const center = () => new THREE.Vector3(B.BW() / 2, 0, 174);

  // kabloların içinden geçemeyeceği kutu (yaklaşık)
  function block(cx, cz, hx, hz, y0, y1) { st.obs.push({ x0: cx - hx, x1: cx + hx, z0: cz - hz, z1: cz + hz, y0, y1 }); }
  function blockAlong(M, dir, halfLen, rad, y0, y1) {
    block(M.x, M.z, Math.abs(dir.x) * halfLen + rad, Math.abs(dir.z) * halfLen + rad, y0, y1);
  }

  // ---------- parçalar ----------
  function legs(a, b, h, ia, ib, m = METAL, r = 0.9) {
    // a, b: delik konumları; ia, ib: gövdenin bağlandığı noktalar (h yüksekliğinde)
    partsG.add(tube([a.clone().setY(-3), a.clone().setY(h * 0.55), ia], r, m, 0.2));
    partsG.add(tube([b.clone().setY(-3), b.clone().setY(h * 0.55), ib], r, m, 0.2));
  }

  function twoLead(p, d) {
    const a = P(p.a.r, p.a.c), b = P(p.b.r, p.b.c);
    const v = b.clone().sub(a), dist = v.length() || 1, dir = v.clone().divideScalar(dist);
    const M = a.clone().add(b).multiplyScalar(0.5);
    const perp = new THREE.Vector3(-dir.z, 0, dir.x);

    if (p.type === 'wire') {
      // tüpü fizik çözümünden sonra çiziyoruz (drawWires); burada sadece uçlar
      const col = p.col || '#e0452b';
      st.wires.push({ a, b, col, id: p.id });
      const dark = '#' + new THREE.Color(col).multiplyScalar(0.62).getHexString();
      [a, b].forEach((q) => {
        const pin = mesh(new THREE.CylinderGeometry(0.9, 0.9, 7, 8), METAL, false); pin.position.copy(q).setY(-2.3);
        const collar = mesh(new THREE.CylinderGeometry(WIRE_R * 1.08, WIRE_R * 1.32, COLLAR_TOP - 1.2, 16), mat(dark, { roughness: 0.4 }));
        collar.position.copy(q).setY(1.2 + (COLLAR_TOP - 1.2) / 2);
        // uca basılı tutunca sadece bu uç taşınsın
        const end = q === a ? 'a' : 'b';
        pin.userData.end = end; collar.userData.end = end;
        partsG.add(pin, collar);
      });
      return M.setY(Math.min(22, dist * 0.3) + 8);
    }

    if (p.type === 'btn') {
      // kare gövdeli buton: basılıyken başlık içeri girer ve yeşil halka yanar; dokununca basılır/bırakılır
      const H = 5, on = !!p.on;
      legs(a, b, H, M.clone().addScaledVector(dir, -8).setY(H), M.clone().addScaledVector(dir, 8).setY(H));
      const body = mesh(new THREE.BoxGeometry(18, 9, 18), mat('#2b2b2b', { roughness: 0.6 })); body.rotation.y = -Math.atan2(dir.z, dir.x);
      body.position.copy(M).setY(H + 4.5); body.userData.swId = p.id; partsG.add(body);
      const cap = mesh(new THREE.CylinderGeometry(5.6, 5.6, on ? 1.5 : 5, 20), mat(on ? '#8f2a1c' : '#e0452b', { roughness: 0.35 }));
      cap.position.copy(M).setY(H + 9 + (on ? 0.75 : 2.5)); cap.userData.swId = p.id; partsG.add(cap);
      if (on) { const ring = mesh(new THREE.TorusGeometry(6.6, 0.9, 8, 28).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#53e08a' }), false); ring.position.copy(M).setY(H + 9.3); ring.userData.swId = p.id; partsG.add(ring); }
      blockAlong(M, dir, 9, 9, 0, H + 14);
      return M.setY(H + 14);
    }

    if (p.type === 'res') {
      const H = 8, Lb = Math.max(12, Math.min(28, dist - 8));
      const ia = M.clone().addScaledVector(dir, -Lb / 2).setY(H), ib = M.clone().addScaledVector(dir, Lb / 2).setY(H);
      legs(a, b, H, ia, ib);
      const hot = !p.burnt && d.p > B.PMAX;
      const bodyCol = p.burnt ? '#2a1d14' : hot ? '#f0a46a' : '#e7cf9d';
      const body = alongDir(mesh(new THREE.CapsuleGeometry(5.2, Math.max(1, Lb - 10.4), 6, 18), mat(bodyCol, hot ? { emissive: '#ff5a1f', emissiveIntensity: 0.6 } : {})), dir);
      body.position.copy(M).setY(H);
      partsG.add(body);
      blockAlong(M, dir, Lb / 2, 5.2, H - 5.2, H + 5.2);
      if (!p.burnt) {
        const s = Lb / 28;
        [...B.bands(p.value), '#c9a227'].forEach((c, i) => {
          const off = (i < 3 ? -9 + i * 5 : 7) * s + 1.3 * s;
          const band = alongDir(mesh(new THREE.CylinderGeometry(5.45, 5.45, 2.6 * s, 18), mat(c, i === 3 ? { metalness: 0.7, roughness: 0.35 } : {}), false), dir);
          band.position.copy(M).addScaledVector(dir, off).setY(H);
          partsG.add(band);
        });
      } else addSmoke(M.clone().setY(H + 6));
      return M.setY(H);
    }

    if (p.type === 'ldr') {
      // LDR: bej disk, üstünde kıvrımlı hat; ışık arttıkça üstüne düşen ışık parlar
      const H = 9, q = B.potPos(p);
      legs(a, b, H, M.clone().addScaledVector(dir, -4).setY(H), M.clone().addScaledVector(dir, 4).setY(H));
      const tex = canvasTex(128, 128, (g, w) => {
        g.fillStyle = p.burnt ? '#2a1d14' : '#ecd8ad'; g.fillRect(0, 0, w, w);
        if (p.burnt) return;
        g.strokeStyle = '#b5482a'; g.lineWidth = 9; g.beginPath(); g.moveTo(34, 38);
        [[94, 38], [94, 55], [34, 55], [34, 72], [94, 72], [94, 90], [34, 90]].forEach(([x, y]) => g.lineTo(x, y)); g.stroke();
      }, 'ldr' + !!p.burnt);
      const side = mat(p.burnt ? '#2a1d14' : '#c9a873', { roughness: 0.6 });
      const body = mesh(new THREE.CylinderGeometry(9.5, 9.5, 4, 28), [side, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35 }), side]);
      body.rotation.y = -Math.atan2(dir.z, dir.x); body.position.copy(M).setY(H + 2); partsG.add(body);
      if (!p.burnt && q > 0.03) partsG.add(glow('#ffe27a', M.clone().setY(H + 7), 26 + q * 34, 0.12 + q * 0.5));
      if (p.burnt) addSmoke(M.clone().setY(H + 8));
      blockAlong(M, dir, 2, 9.5, 0, H + 5);
      return M.setY(H + 4);
    }

    if (p.type === 'buz') {
      // aktif buzzer: siyah silindir, üstünde ses deliği; öterken halkalar yayılır
      const H = 4, hb = 13, on = !p.burnt && B.S.supply.on && B.buzOn(d);
      legs(a, b, H, M.clone().addScaledVector(dir, -5).setY(H), M.clone().addScaledVector(dir, 5).setY(H));
      const body = mesh(new THREE.CylinderGeometry(12, 12, hb, 32), mat(p.burnt ? '#2a1d14' : '#1b1b1d', { roughness: 0.5 })); body.position.copy(M).setY(H + hb / 2); partsG.add(body);
      const rim = mesh(new THREE.TorusGeometry(9, 0.7, 8, 32).rotateX(Math.PI / 2), mat('#34383d'), false); rim.position.copy(M).setY(H + hb); partsG.add(rim);
      const hole = mesh(new THREE.CylinderGeometry(2.6, 2.6, 0.5, 16), mat(on ? '#ffd34d' : '#55595f', on ? { emissive: '#ffb020', emissiveIntensity: 0.9 } : {}), false); hole.position.copy(M).setY(H + hb + 0.2); partsG.add(hole);
      const ps = mat('#ff6a55', { roughness: 0.5 }), pc = M.clone().addScaledVector(dir, -6.2).setY(H + hb + 0.3);
      [[4.6, 1.2], [1.2, 4.6]].forEach(([x, z]) => { const o = mesh(new THREE.BoxGeometry(x, 0.5, z), ps, false); o.position.copy(pc); o.rotation.y = -Math.atan2(dir.z, dir.x); partsG.add(o); });
      if (on) for (let i = 0; i < 2; i++) {
        const w = new THREE.Mesh(new THREE.TorusGeometry(10, 0.5, 6, 36).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffd34d', transparent: true, opacity: 0, depthWrite: false }));
        w.position.copy(M).setY(H + hb + 2); w.userData.wave = i / 2; w.userData.y = H + hb + 2; partsG.add(w); st.spin.push(w);
      }
      if (p.burnt) addSmoke(M.clone().setY(H + hb + 4));
      block(M.x, M.z, 12, 12, 0, H + hb + 1);
      return M.setY(H + hb);
    }

    if (p.type === 'mot') {
      // küçük DC motor: dik duran metal gövde, üstünde dönen pervane
      const H = 4, hb = 20, sp = p.burnt || !B.S.supply.on ? 0 : B.motSpd(d);
      legs(a, b, H, M.clone().addScaledVector(dir, -7).setY(H), M.clone().addScaledVector(dir, 7).setY(H));
      const body = mesh(new THREE.CylinderGeometry(12.5, 12.5, hb, 32), mat(p.burnt ? '#2a1d14' : '#aeb6be', { metalness: 0.65, roughness: 0.35 })); body.position.copy(M).setY(H + hb / 2); partsG.add(body);
      const base = mesh(new THREE.CylinderGeometry(12.7, 12.7, 4, 32), mat('#f4f4f0', { roughness: 0.5 }), false); base.position.copy(M).setY(H + 2); partsG.add(base);
      const nose = mesh(new THREE.CylinderGeometry(4, 4, 2.5, 20), mat('#8b939b', { metalness: 0.6, roughness: 0.4 }), false); nose.position.copy(M).setY(H + hb + 1.2); partsG.add(nose);
      const shaft = mesh(new THREE.CylinderGeometry(1, 1, 8, 10), METAL, false); shaft.position.copy(M).setY(H + hb + 5); partsG.add(shaft);
      const fan = new THREE.Group(), fm = mat('#f0a400', { roughness: 0.4 });
      for (let i = 0; i < 3; i++) {
        const arm = new THREE.Group(), bl = mesh(new THREE.CapsuleGeometry(3.6, 8, 4, 12).rotateX(Math.PI / 2).scale(1, 0.16, 1), fm, !sp); bl.position.set(0, 0, 9); bl.rotation.z = 0.35;
        arm.rotation.y = i * Math.PI * 2 / 3; arm.add(bl); fan.add(arm);
      }
      const hub = mesh(new THREE.CylinderGeometry(2.8, 2.8, 3, 16), fm, false); fan.add(hub);
      fan.position.copy(M).setY(H + hb + 8); partsG.add(fan);
      if (sp) { fan.userData.spin = sp; fan.traverse((o) => { o.userData.live = true; }); st.spin.push(fan); }
      if (p.burnt) addSmoke(M.clone().setY(H + hb + 10));
      block(M.x, M.z, 13, 13, 0, H + hb + 10);
      return M.setY(H + hb);
    }

    if (p.type === 'diode') {
      // 1N4001 siyah plastik + gri bant, 1N4148 ve zener turuncu cam + siyah bant; bant katot (b) tarafında
      const D = (B.DIODES && B.DIODES[p.model]) || { imax: 1 };
      const H = 7, Lb = Math.max(10, Math.min(18, dist - 10)), glass = p.model !== '1n4001', z = D.vz > 0;
      const ia = M.clone().addScaledVector(dir, -Lb / 2).setY(H), ib = M.clone().addScaledVector(dir, Lb / 2).setY(H);
      legs(a, b, H, ia, ib);
      const hot = !p.burnt && (z ? Math.abs(d.p || 0) > D.pmax : Math.abs(d.i || 0) > D.imax);
      const bodyCol = p.burnt ? '#2a1d14' : glass ? (hot ? '#ff9a3c' : '#e8762c') : (hot ? '#5a3a2a' : '#232323');
      const R = glass ? 3.4 : 4.2;
      const bm = mat(bodyCol, glass && !p.burnt ? { transparent: true, opacity: 0.88, roughness: 0.15, metalness: 0.05 } : hot ? { emissive: '#ff5a1f', emissiveIntensity: 0.5 } : { roughness: 0.45 });
      const body = alongDir(mesh(new THREE.CylinderGeometry(R, R, Lb, 18), bm), dir);
      body.position.copy(M).setY(H);
      partsG.add(body);
      blockAlong(M, dir, Lb / 2, R, H - R, H + R);
      if (!p.burnt) {
        const band = alongDir(mesh(new THREE.CylinderGeometry(R + 0.12, R + 0.12, Lb * 0.16, 18), mat(glass ? '#151515' : '#c9ccd1', glass ? {} : { metalness: 0.5, roughness: 0.4 }), false), dir);
        band.position.copy(M).addScaledVector(dir, Lb * 0.3).setY(H);
        partsG.add(band);
      } else addSmoke(M.clone().setY(H + 6));
      return M.setY(H);
    }

    if (p.type === 'led') {
      const L = B.LEDS[p.color];
      const br = p.burnt ? 0 : B.ledBr(d.i || 0);
      const H = 12;
      block(M.x, M.z, 7.6, 7.6, 0, H + 17);
      legs(a, b, H, M.clone().addScaledVector(dir, -2.6).setY(H), M.clone().addScaledVector(dir, 2.6).setY(H));
      // sönükken koyu ve donuk, yanınca parlak: fark net görünsün
      const lit = br > 0.02;
      const base = new THREE.Color(p.burnt ? '#4a4a4a' : L.col);
      const col = p.burnt ? base : lit ? base.clone().lerp(new THREE.Color('#ffffff'), 0.08 * br) : base.clone().multiplyScalar(0.38);
      const lm = new THREE.MeshStandardMaterial({ color: col, emissive: lit ? base : '#000000', emissiveIntensity: lit ? 0.8 + br * 2.4 : 0, transparent: true, opacity: p.burnt ? 1 : lit ? 0.95 : 0.7, roughness: lit ? 0.1 : 0.35 });
      const rim = mesh(new THREE.CylinderGeometry(7.6, 7.6, 1.6, 24), lm); rim.position.copy(M).setY(H + 0.8);
      const cyl = mesh(new THREE.CylinderGeometry(6.6, 6.6, 9, 24), lm); cyl.position.copy(M).setY(H + 6);
      const dome = mesh(new THREE.SphereGeometry(6.6, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), lm); dome.position.copy(M).setY(H + 10.5);
      partsG.add(rim, cyl, dome);
      if (lit) {
        // içte beyaza yakın sıcak nokta, etrafında hale, masaya düşen renkli ışık
        const core = mesh(new THREE.SphereGeometry(2.6 + br * 1.4, 12, 8), new THREE.MeshBasicMaterial({ color: base.clone().lerp(new THREE.Color('#ffffff'), 0.45) }), false);
        core.position.copy(M).setY(H + 8);
        partsG.add(core);
        partsG.add(glow(L.col, M.clone().setY(H + 9), 50 + br * 80, 0.55 + br * 0.45));
        partsG.add(glow('#ffffff', M.clone().setY(H + 9), 16 + br * 18, 0.35 + br * 0.4));
        const pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: glowTex, color: L.col, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.35 + br * 0.5, depthWrite: false }));
        pool.rotation.x = -Math.PI / 2; pool.position.copy(M).setY(0.3);
        const ps = 70 + br * 90; pool.scale.set(ps, ps, 1);
        partsG.add(pool);
      }
      if (p.label) { const lb = label(p.label, '#2c3e50', '#fff', 11); lb.position.copy(M).setY(H + 30); partsG.add(lb); }
      if (p.burnt) addSmoke(M.clone().setY(H + 16));
      return M.setY(H + 8);
    }

    if (p.type === 'cap') {
      if (p.value < 1e-6) {
        const H = 7;
        legs(a, b, H, M.clone().addScaledVector(dir, -3).setY(H), M.clone().addScaledVector(dir, 3).setY(H));
        const disc = mesh(new THREE.CylinderGeometry(8.5, 8.5, 3.4, 28), mat('#d9902f', { roughness: 0.6 }));
        disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), perp);
        disc.position.copy(M).setY(H + 8);
        partsG.add(disc);
        block(M.x, M.z, 8.5, 8.5, H, H + 16.5);
        const lb = label(B.t2(p.value * 1e9) + 'n', '#3a2205', '#ffd9a0', 9); lb.position.copy(M).setY(H + 24); partsG.add(lb);
        return M.setY(H + 8);
      }
      const H = 4;
      legs(a, b, H, M.clone().addScaledVector(dir, -3).setY(H), M.clone().addScaledVector(dir, 3).setY(H));
      const can = mesh(new THREE.CylinderGeometry(8, 8, 20, 28), mat('#1f418c', { roughness: 0.35 }));
      can.position.copy(M).setY(H + 10);
      const ang = Math.atan2(-dir.z, dir.x) ; // eksi bacak (b) tarafına şerit
      const stripe = mesh(new THREE.CylinderGeometry(8.15, 8.15, 20, 12, 1, true, ang + Math.PI / 2 - 0.45, 0.9), mat('#c9d4ea'), false);
      stripe.position.copy(can.position);
      const lid = mesh(new THREE.CylinderGeometry(7.6, 7.6, 0.6, 28), METAL); lid.position.copy(M).setY(H + 20.3);
      partsG.add(can, stripe, lid);
      block(M.x, M.z, 8, 8, 0, H + 20.6);
      const lb = label(B.fmtC(p.value).replace(' ', ''), '#2c3e50', '#fff', 9); lb.position.copy(M).setY(H + 34); partsG.add(lb);
      return M.setY(H + 10);
    }

    if (p.type === 'ind') {
      const H = 9, Lb = Math.max(14, Math.min(30, dist - 8));
      legs(a, b, H, M.clone().addScaledVector(dir, -Lb / 2).setY(H), M.clone().addScaledVector(dir, Lb / 2).setY(H));
      const core = alongDir(mesh(new THREE.CylinderGeometry(6.5, 6.5, Lb, 24), mat('#b87333', { metalness: 0.6, roughness: 0.35 })), dir);
      core.position.copy(M).setY(H);
      partsG.add(core);
      blockAlong(M, dir, Lb / 2, 7.5, H - 7.5, H + 7.5);
      const n = Math.max(3, Math.round(Lb / 4));
      for (let i = 0; i < n; i++) {
        const ring = alongDir(mesh(new THREE.TorusGeometry(6.6, 0.9, 6, 24).rotateX(Math.PI / 2), mat('#7a4a1e'), false), dir);
        ring.position.copy(M).addScaledVector(dir, -Lb / 2 + (i + 0.5) * Lb / n).setY(H);
        partsG.add(ring);
      }
      const lb = label(B.fmtL(p.value).replace(' ', ''), '#2c3e50', '#fff', 9); lb.position.copy(M).setY(H + 20); partsG.add(lb);
      return M.setY(H);
    }

    // vdc / sig: kutu şeklinde kaynak
    const isV = p.type === 'vdc';
    const bw = isV ? 30 : 36, bd = isV ? 22 : 26, bh = 16, H = 5;
    legs(a, b, H, M.clone().addScaledVector(dir, -6).setY(H), M.clone().addScaledVector(dir, 6).setY(H), mat(isV ? '#c0392b' : '#2c3e50'), 1.1);
    const topTex = isV
      ? canvasTex(240, 176, (g, w, h) => {
          g.fillStyle = '#2c3238'; g.fillRect(0, 0, w, h);
          g.fillStyle = '#0b0d0e'; roundRect(g, 20, 40, w - 40, h - 80, 14); g.fill();
          g.fillStyle = '#7dff9e'; g.font = '800 64px "Share Tech Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(B.t2(p.value) + 'V', w / 2, h / 2 + 2);
        }, 'vdc' + p.value)
      : canvasTex(288, 208, (g, w, h) => {
          g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, w, h);
          g.strokeStyle = '#2c3e50'; g.lineWidth = 10; g.beginPath();
          const wv = p.wave === 'square' || p.wave === 'tri' ? p.wave : 'sine';
          const fy = (u) => wv === 'square' ? (u < 0.5 ? 1 : -1) : wv === 'tri' ? (u < 0.25 ? 4 * u : u < 0.75 ? 2 - 4 * u : 4 * u - 4) : Math.sin(u * Math.PI * 2);
          g.lineJoin = 'round';
          for (let x = 0; x <= 160; x += 2) { const X = w / 2 - 80 + x, Y = 80 - fy(Math.min(x / 160, 0.9999)) * 34; x ? g.lineTo(X, Y) : g.moveTo(X, Y); }
          g.stroke();
          g.fillStyle = '#2c3e50'; roundRect(g, 20, 134, w - 40, 56, 10); g.fill();
          g.fillStyle = '#fff'; g.font = '800 40px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
          g.fillText(B.fmtF(p.freq).replace(' ', ''), w / 2, 163);
        }, 'sig' + p.freq + (p.wave || ''));
    const sideM = mat(isV ? '#2c3238' : '#e4e4de');
    const topM = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.6 });
    const box = mesh(new THREE.BoxGeometry(bw, bh, bd), [sideM, sideM, topM, sideM, sideM, sideM]);
    box.position.copy(M).setY(H + bh / 2);
    box.rotation.y = Math.atan2(-dir.z, dir.x);
    partsG.add(box);
    block(M.x, M.z, Math.max(bw, bd) / 2, Math.max(bw, bd) / 2, 0, H + bh);
    const plus = label('+', '#c0392b', '#fff', 9); plus.position.copy(a).addScaledVector(perp, 10).setY(14); partsG.add(plus);
    return M.setY(H + bh);
  }

  function icPart(p, d) {
    const C = B.ICS[p.chip], w = C.n / 2;
    const xa = B.hx(p.a.c) - 13, xb = B.hx(p.a.c + w - 1) + 13, za = B.hy(6) + 5, zb = B.hy(7) - 5;
    const bw = xb - xa, bd = zb - za, y0 = 3, bh = 8;
    // bacaklar
    for (let k = 1; k <= C.n; k++) {
      const q = B.icPin(p, k), x = B.hx(q.c), z = B.hy(q.r), zEdge = q.r === 6 ? za : zb;
      const v = mesh(new THREE.BoxGeometry(2.6, 10, 1), METAL); v.position.set(x, 2, z);
      const hz = mesh(new THREE.BoxGeometry(5, 1, Math.abs(zEdge - z) + 1), METAL); hz.position.set(x, y0 + 3.5, (z + zEdge) / 2);
      partsG.add(v, hz);
    }
    const name = C.name, burnt = !!p.burnt;
    const tex = canvasTex(Math.round(bw * 6), Math.round(bd * 6), (g, W, H) => {
      g.fillStyle = burnt ? '#3a281d' : '#1d1f22'; g.fillRect(0, 0, W, H);
      g.fillStyle = '#3e4349'; g.beginPath(); g.arc(0, H / 2, 30, -Math.PI / 2, Math.PI / 2); g.fill();
      g.fillStyle = '#7b8087'; g.beginPath(); g.arc(13 * 6, H - 36, 12, 0, Math.PI * 2); g.fill();
      g.fillStyle = burnt ? '#8a6d5a' : '#e8eaec'; g.font = '600 72px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(name, W / 2, H / 2 + 4);
    }, 'ic' + p.chip + burnt + bw);
    const sideM = mat(burnt ? '#3a281d' : '#1d1f22', { roughness: 0.7 });
    const box = mesh(new THREE.BoxGeometry(bw, bh, bd), [sideM, sideM, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 }), sideM, sideM, sideM]);
    box.position.set((xa + xb) / 2, y0 + bh / 2, (za + zb) / 2);
    partsG.add(box);
    st.obs.push({ x0: xa, x1: xb, z0: za, z1: zb, y0: 0, y1: y0 + bh });
    if (d && d.powered) {
      B.outLevels(p, C).forEach((o) => {
        const q = B.icPin(p, o.k);
        const on = o.level, col = on ? '#ff6b3d' : '#4b5563';
        const dot = mesh(new THREE.SphereGeometry(2.6, 12, 8), new THREE.MeshStandardMaterial({ color: col, emissive: on ? col : '#000', emissiveIntensity: on ? 1.6 : 0 }), false);
        dot.position.set(B.hx(q.c), y0 + bh + 0.6, q.r === 6 ? za + 5 : zb - 5);
        partsG.add(dot);
        if (on) partsG.add(glow('#ff6b3d', dot.position.clone().setY(y0 + bh + 3), 14, 0.6));
      });
    }
    if (burnt) addSmoke(new THREE.Vector3((xa + xb) / 2, y0 + bh + 4, (za + zb) / 2));
    return new THREE.Vector3((xa + xb) / 2, y0 + bh, (za + zb) / 2);
  }

  const SEGG = { a: [[-10, -24], [10, -24]], b: [[14, -20], [14, -4]], c: [[14, 4], [14, 20]], d: [[-10, 24], [10, 24]], e: [[-14, 4], [-14, 20]], f: [[-14, -20], [-14, -4]], g: [[-10, 0], [10, 0]] };
  function segPart(p, d) {
    const xa = B.hx(p.a.c) - 13, xb = B.hx(p.a.c + 4) + 13, za = B.hy(6) - 13, zb = B.hy(7) + 13;
    const bw = xb - xa, bd = zb - za, bh = 12, k = 5;
    const br = (s) => (p.burnt || !d || !d.seg ? 0 : B.ledBr(d.seg[s] || 0));
    const tex = canvasTex(Math.round(bw * k), Math.round(bd * k), (g, W, H) => {
      g.fillStyle = p.burnt ? '#2a1d14' : '#19191b'; g.fillRect(0, 0, W, H);
      const cx = (bw / 2 - 6) * k, cy = (bd / 2) * k;
      g.lineCap = 'round'; g.lineWidth = 6 * k;
      for (const [s, [[x1, y1], [x2, y2]]] of Object.entries(SEGG)) {
        const b = br(s);
        g.strokeStyle = b > 0.02 ? `rgba(255,59,48,${0.45 + 0.55 * b})` : '#3d1717';
        g.beginPath(); g.moveTo(cx + x1 * k, cy + y1 * k); g.lineTo(cx + x2 * k, cy + y2 * k); g.stroke();
      }
      const bdp = br('dp'); g.fillStyle = bdp > 0.02 ? '#ff3b30' : '#3d1717';
      g.beginPath(); g.arc(cx + 24 * k, cy + 25 * k, 3.4 * k, 0, Math.PI * 2); g.fill();
    });
    const sideM = mat(p.burnt ? '#2a1d14' : '#19191b', { roughness: 0.6 });
    const topM = new THREE.MeshBasicMaterial({ map: tex });
    const box = mesh(new THREE.BoxGeometry(bw, bh, bd), [sideM, sideM, topM, sideM, sideM, sideM]);
    box.userData.tex = tex;
    box.position.set((xa + xb) / 2, bh / 2 + 1, (za + zb) / 2);
    partsG.add(box);
    st.obs.push({ x0: xa, x1: xb, z0: za, z1: zb, y0: 0, y1: bh + 1 });
    const any = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].some((s) => br(s) > 0.02);
    if (any) partsG.add(glow('#ff3b30', new THREE.Vector3((xa + xb) / 2 - 6, bh + 4, (za + zb) / 2), 70, 0.35));
    if (p.burnt) addSmoke(new THREE.Vector3((xa + xb) / 2, bh + 6, (za + zb) / 2));
    return new THREE.Vector3((xa + xb) / 2, bh, (za + zb) / 2);
  }

  // röle: mavi kutu, üstünde içindeki kontak ve bobin çizili; bobin çekince kol NA'ya geçer
  function rlyPart(p, d) {
    const xa = B.hx(p.a.c) - 13, xb = B.hx(p.a.c + 4) + 13, za = B.hy(6) - 13, zb = B.hy(7) + 13, bw = xb - xa, bd = zb - za, bh = 26, k = 6, on = !p.burnt && !!(d && d.on);
    const tex = canvasTex(Math.round(bw * k), Math.round(bd * k), (g) => {
      g.scale(k, k); g.fillStyle = p.burnt ? '#2a1d14' : '#1f5fd6'; g.fillRect(0, 0, bw, bd);
      const x0 = 13, x4 = bw - 13, cx = bw / 2, my = bd / 2 - 3;
      g.fillStyle = '#fff'; g.font = '800 8.5px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      [['NK', x0, 7], [tx('ORTAK'), cx, 7], ['NA', x4, 7], [tx('BOBİN'), cx, bd - 7]].forEach(([t, x, y]) => g.fillText(t, x, y));
      g.strokeStyle = '#dbe8ff'; g.lineWidth = 2; g.lineCap = 'round'; g.lineJoin = 'round';
      const line = (...q) => { g.beginPath(); q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); };
      line([x0, 13], [x0, my + 3], [cx - 16, my + 3]); line([x4, 13], [x4, my + 3], [cx + 16, my + 3]); line([cx, 13], [cx, my - 9]);
      g.fillStyle = '#dbe8ff'; [-15, 15].forEach((o) => { g.beginPath(); g.arc(cx + o, my + 3, 2.8, 0, 7); g.fill(); });
      g.strokeStyle = on ? '#53e08a' : '#ffd34d'; g.lineWidth = 3.6; line([cx, my - 9], [cx + (on ? 13 : -13), my + 1]);
      g.strokeStyle = on ? '#53e08a' : '#dbe8ff'; g.lineWidth = 2; g.beginPath(); g.moveTo(x0, bd - 4); g.lineTo(x0, bd - 16); g.lineTo(cx - 20, bd - 16);
      for (let i = 0; i < 5; i++) g.quadraticCurveTo(cx - 16 + i * 8, bd - 25, cx - 12 + i * 8, bd - 16);
      g.lineTo(x4, bd - 16); g.lineTo(x4, bd - 4); g.stroke();
    }, 'rly' + on + !!p.burnt + I18N.lang);
    const side = mat(p.burnt ? '#2a1d14' : '#1a50b8', { roughness: 0.45 });
    const box = mesh(new THREE.BoxGeometry(bw, bh, bd), [side, side, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 }), side, side, side]);
    box.position.set((xa + xb) / 2, 1.5 + bh / 2, (za + zb) / 2); partsG.add(box);
    st.obs.push({ x0: xa, x1: xb, z0: za, z1: zb, y0: 0, y1: bh + 2 });
    if (p.burnt) addSmoke(new THREE.Vector3((xa + xb) / 2, bh + 6, (za + zb) / 2));
    return new THREE.Vector3((xa + xb) / 2, bh + 1.5, (za + zb) / 2);
  }

  // güç MOSFET'i (TO-220): siyah gövde, arkasında delikli metal sırt
  function to220(p, d) {
    const T = B.fetOf(p), z0 = B.hy(p.a.r), xa = B.hx(p.a.c), xb = B.hx(p.b.c), xm = (xa + xb) / 2, y0 = 7, H = 20, W = xb - xa + 16, zb = z0 - 3;
    const hot = !p.burnt && (Math.abs(d.id || 0) > T.idmax || Math.abs(d.p || 0) > T.pmax), col = p.burnt ? '#2a1d14' : hot ? '#5a3a2a' : '#1d1d1f';
    [xa, xm, xb].forEach((x) => { const pin = mesh(new THREE.BoxGeometry(2, y0 + 4, 1), METAL, false); pin.position.set(x, y0 / 2 - 2, z0); partsG.add(pin); });
    const tex = canvasTex(256, 128, (g, w, h) => {
      g.fillStyle = col; g.fillRect(0, 0, w, h);
      g.fillStyle = '#e8e8e8'; g.font = '800 46px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(T.name, w / 2, h * 0.34);
      g.font = '800 34px Archivo, sans-serif';
      T.legs.split('').forEach((L, i) => { g.fillStyle = L === 'G' ? '#6fa8ff' : L === 'D' ? '#ff8a7a' : '#cfd8dc'; g.fillText(L, w * (0.5 + (i - 1) * (xm - xa) / W), h * 0.78); });
    }, 'to220' + p.model + (p.burnt ? 'x' : hot ? 'h' : ''));
    const bm = mat(col, hot ? { emissive: '#ff5a1f', emissiveIntensity: 0.4 } : { roughness: 0.6 }), tab = mat('#b9c0c7', { metalness: 0.7, roughness: 0.35 });
    const body = mesh(new THREE.BoxGeometry(W, H, 8), [bm, bm, bm, bm, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }), bm]); body.position.set(xm, y0 + H / 2, zb); partsG.add(body);
    const back = mesh(new THREE.BoxGeometry(W, H + 13, 2.4), tab); back.position.set(xm, y0 + (H + 13) / 2, zb - 5.2); partsG.add(back);
    const hole = mesh(new THREE.CylinderGeometry(3.2, 3.2, 2.8, 20).rotateX(Math.PI / 2), mat('#2b2f34'), false); hole.position.set(xm, y0 + H + 6.5, zb - 5.2); partsG.add(hole);
    block(xm, zb - 1, W / 2, 6, 0, y0 + H + 13);
    if (p.burnt) addSmoke(new THREE.Vector3(xm, y0 + H + 14, zb));
    return new THREE.Vector3(xm, y0 + H, zb);
  }

  // potansiyometre: 3 bacak yan yana, mavi gövde 1. bacak tarafından bakınca sürgünün konumunu gösteren beyaz topuz
  function potPart(p, d) {
    const y0 = 4, Hb = 14, z0 = B.hy(p.a.r), zb = z0 - 6, xa = B.hx(p.a.c), xb = B.hx(p.b.c), xm = (xa + xb) / 2, W = xb - xa + 18;
    const pos = Math.min(1, Math.max(0, typeof p.pos === 'number' ? p.pos : 0.5));
    const hot = !p.burnt && Math.max(Math.abs(d.i12 || 0), Math.abs(d.i23 || 0)) > Math.sqrt(0.25 / p.value);
    [xa, xm, xb].forEach((x) => { const pin = mesh(new THREE.CylinderGeometry(0.9, 0.9, 9, 8), METAL, false); pin.position.set(x, -0.5, z0); partsG.add(pin); });
    const body = mesh(new THREE.BoxGeometry(W, Hb, 24), mat(p.burnt ? '#2a1d14' : hot ? '#e8742c' : '#2f6fd6', hot ? { emissive: '#ff5a1f', emissiveIntensity: 0.5 } : { roughness: 0.5 }));
    body.position.set(xm, y0 + Hb / 2, zb); partsG.add(body);
    block(xm, zb, W / 2, 12, 0, y0 + Hb + 5);
    const knob = mesh(new THREE.CylinderGeometry(9, 9, 4, 28), mat(p.burnt ? '#4a4a4a' : '#f4f4f0', { roughness: 0.4 }));
    knob.position.set(xm, y0 + Hb + 2, zb); partsG.add(knob);
    const ang = (-135 + 270 * pos) * Math.PI / 180;
    const slot = mesh(new THREE.BoxGeometry(2.2, 1.2, 7.5), mat('#2c3e50'), false);
    slot.position.set(xm + Math.sin(ang) * 3.6, y0 + Hb + 4.3, zb - Math.cos(ang) * 3.6); slot.rotation.y = Math.PI - ang; partsG.add(slot);
    if (p.burnt) addSmoke(new THREE.Vector3(xm, y0 + Hb + 8, zb));
    return new THREE.Vector3(xm, y0 + Hb, zb);
  }

  // transistör: TO-92 yarım silindir siyah gövde, düz yüzü öne (+z) bakar; bacak harfleri düz yüzün altında
  function bjtPart(p, d) {
    const fet = p.type === 'fet', T = fet ? B.fetOf(p) : (B.BJTS && B.BJTS[p.model]) || { name: 'BJT', legs: 'CBE', icmax: 0.1, pmax: 0.5 };
    if (fet && T.pmax > 1) return to220(p, d);
    const z0 = B.hy(p.a.r), xa = B.hx(p.a.c), xb = B.hx(p.b.c), xm = (xa + xb) / 2, y0 = 6, H = 20, R = (xb - xa) / 2 + 6, zb = z0 - 2;
    const hot = !p.burnt && (Math.abs((fet ? d.id : d.ic) || 0) > (fet ? T.idmax : T.icmax) || Math.abs(d.p || 0) > T.pmax);
    [xa, xm, xb].forEach((x) => { const pin = mesh(new THREE.CylinderGeometry(0.8, 0.8, y0 + 4, 8), METAL, false); pin.position.set(x, y0 / 2 - 2, z0); partsG.add(pin); });
    const col = p.burnt ? '#2a1d14' : hot ? '#5a3a2a' : '#1d1d1d';
    const tex = canvasTex(256, 128, (g, w, h) => {
      g.fillStyle = col; g.fillRect(0, 0, w, h);
      g.fillStyle = '#e8e8e8'; g.font = '800 40px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(T.name, w / 2, h * 0.36);
      g.font = '800 30px Archivo, sans-serif';
      T.legs.split('').forEach((L, i) => { g.fillStyle = L === 'B' || L === 'G' ? '#6fa8ff' : L === 'C' || L === 'D' ? '#ff8a7a' : '#cfd8dc'; g.fillText(L, w * (0.2 + 0.3 * i), h * 0.78); });
    }, 'bjt' + p.model + (p.burnt ? 'x' : hot ? 'h' : ''));
    const bodyM = mat(col, hot ? { emissive: '#ff5a1f', emissiveIntensity: 0.4 } : { roughness: 0.6 });
    // yarım silindir (eğri yüzü arkada), üstte ve altta kapak
    const half = mesh(new THREE.CylinderGeometry(R, R, H, 24, 1, false, Math.PI / 2, Math.PI), bodyM);
    half.position.set(xm, y0 + H / 2, zb); partsG.add(half);
    const face = mesh(new THREE.PlaneGeometry(2 * R, H), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }), false);
    face.position.set(xm, y0 + H / 2, zb + 0.01); partsG.add(face);
    block(xm, zb - R / 2, R, R / 2, 0, y0 + H);
    if (p.burnt) addSmoke(new THREE.Vector3(xm, y0 + H + 4, zb - R / 2));
    return new THREE.Vector3(xm, y0 + H, zb - R / 2);
  }

  function swPart(p) {
    const x = B.hx(p.a.c), z = B.hy(p.a.r);
    const on = !!p.on;
    const tex = canvasTex(128, 128, (g, w, h) => {
      g.fillStyle = on ? '#ff5a3c' : '#4a5058'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#fff'; g.font = '800 84px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(on ? '1' : '0', w / 2, h / 2 + 4);
    }, 'sw' + on);
    const sideM = mat(on ? '#d9472c' : '#3b4047');
    const box = mesh(new THREE.BoxGeometry(20, 10, 20), [sideM, sideM, new THREE.MeshStandardMaterial({ map: tex }), sideM, sideM, sideM]);
    box.position.set(x, 5, z);
    box.userData.swId = p.id;
    partsG.add(box);
    block(x, z, 10, 10, 0, 10);
    const pin = mesh(new THREE.CylinderGeometry(1, 1, 6, 8), METAL); pin.position.set(x, -1, z); partsG.add(pin);
    if (p.label) { const lb = label(p.label, '#2c3e50', '#fff', 11); lb.position.set(x, 26, z); partsG.add(lb); }
    return new THREE.Vector3(x, 10, z);
  }

  // ---------- multimetre ----------
  // Breadboard'un önünde, masada durur. Ekranı 2D multimetreyle aynı değeri gösterir; dokununca kademe değişir.
  const MODES = [['off', nx('KAPALI')], ['V', 'V⎓'], ['A', 'mA⎓'], ['O', 'Ω'], ['Vac', 'V~'], ['Aac', 'mA~']];
  const MW = 96, ML = 168, MH = 22, MY = -16; // genişlik, boy, kalınlık, masanın yüksekliği

  // ---------- masa düzeni ----------
  // Yerleşim ekrana göre yapılır: u sağa, v aşağıya (izleyiciye doğru). Telefonda (yan görünüm) breadboard dik durur,
  // u/v dünya eksenlerine dönerek eşlenir. Böylece tepsiler, ölçü aletleri ve uyarı kartları ekranda hep aynı yerde kalır:
  // solda kaynaklar ve girişler, üstte parçalar, sağda entegre ve display, altta ölçü aletleri ve onların altında uyarılar.
  const TG = 12, MARG = 40;
  // telefonda (dik ekran) karolar biraz daha büyük: parmakla rahat basılsın
  const tsz = () => (st.face ? { TW: 96, TH: 92 } : { TW: 80, TH: 78 });
  const TRAYS = { top: ['wire', 'res', 'led', 'diode', 'pot', 'ldr', 'bjt', 'fet', 'cap', 'ind'], left: ['vdc', 'sig', 'sw', 'btn'], right: ['ic', 'seg', 'rly', 'mot', 'buz'] };
  const TNAME = { ldr: 'LDR', fet: 'MOSFET', buz: nx('Buzzer'), mot: nx('Motor'), rly: nx('Röle'), wire: nx('Kablo'), res: nx('Direnç'), led: 'LED', diode: nx('Diyot'), pot: nx('Potansiyometre'), bjt: nx('Transistör'), cap: nx('Kondansatör'), ind: nx('Bobin'), vdc: nx('DC kaynak'), sig: nx('Sinyal jen.'), sw: nx('Giriş anahtarı'), btn: nx('Buton'), ic: nx('Entegre'), seg: nx('Display'), delsel: nx('Seçileni kaldır'), clear: nx('Tümünü temizle') };
  const ACTS = ['delsel', 'clear']; // araç değil, basınca hemen iş yapan tuşlar
  const SW = 150, SL = 120, SH = 26; // osiloskop: genişlik, boy, kalınlık
  const CARD_H = 30, CARD_G = 8;
  const half = () => (st.face ? { bu: 174, bv: B.BW() / 2 } : { bu: B.BW() / 2, bv: 174 });
  function L(u, v, y = MY) { const c = center(); return st.face ? new THREE.Vector3(c.x + v, y, c.z - u) : new THREE.Vector3(c.x + u, y, c.z + v); }
  const ROTY = () => (st.face ? Math.PI / 2 : 0);
  function layout() {
    const { bu, bv } = half(), { TW, TH } = tsz();
    const N = TRAYS.top.length, sig = Math.min(N, Math.max(2, Math.floor((2 * bu + 2 * MARG + 40 + TG) / (TW + TG)))), rows = Math.ceil(N / sig), per = Math.ceil(N / rows);
    const tiles = [];
    TRAYS.top.forEach((k, i) => {
      const r = Math.floor(i / per), n = Math.min(per, N - r * per), j = i - r * per;
      tiles.push({ k, u: (j - (n - 1) / 2) * (TW + TG), v: -bv - MARG - TH / 2 - (rows - 1 - r) * (TH + TG) });
    });
    const colX = bu + MARG + TW / 2;
    TRAYS.left.forEach((k, i) => tiles.push({ k, u: -colX, v: (i - 1.5) * (TH + TG) }));
    TRAYS.right.forEach((k, i) => tiles.push({ k, u: colX, v: (i - 1.5) * (TH + TG) }));
    const topV = -bv - MARG - TH - (rows - 1) * (TH + TG);
    const heads = [
      { lines: [tx('Parçalar')], u: 0, v: topV - 26, w: 240 },
      { lines: tx('Kaynaklar|ve girişler').split('|'), u: -colX, v: -2 * (TH + TG) - 30, w: 140 },
      { lines: tx('Entegre|ve çıkışlar').split('|'), u: colX, v: -2 * (TH + TG) - 30, w: 140 },
    ];
    // ölçü aletleri: solda multimetre (yanında kırmızı/siyah uç), sağda osiloskop (yanında CH1/CH2 uçları)
    const v0 = bv + MARG, mu = -110, su = 62, cu = 0, cw = 374;
    // kamera uyarılar çıktığında da kaymasın diye en az iki kartlık yer hep ayrılır
    const n = Math.max(2, cardItems().length);
    // osiloskobun (ve yanında yatan uçların) sağında: seçileni kaldır, tümünü temizle
    const au = su + 125 + 22 + TW / 2;
    tiles.push({ k: 'delsel', u: au, v: v0 + TH / 2 }, { k: 'clear', u: au, v: v0 + TH + TG + TH / 2 });
    const cv0 = v0 + ML + 22, vEnd = n ? cv0 + n * (CARD_H + CARD_G) : v0 + ML;
    const box = { u0: Math.min(-colX - TW / 2, mu - 80), u1: Math.max(colX + TW / 2, au + TW / 2), v0: topV - 34, v1: vEnd + 6 };
    return { tiles, heads, v0, mu, su, cu, cw, cv0, box };
  }
  // ekrandaki yerleşime göre bir aletin yerel noktası: x sağa, z aşağıya
  const instAt = (u0, v0) => (x, y, z) => L(u0 + x, v0 + z, y);

  function flatText(lines, w, h, size, color) {
    const k = 6;
    const tex = canvasTex(Math.round(w * k), Math.round(h * k), (g, W, H) => {
      g.scale(k, k);
      g.fillStyle = color; g.font = `800 ${size}px Archivo, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      lines.forEach((t, i) => g.fillText(t, w / 2, h / 2 + (i - (lines.length - 1) / 2) * size * 1.1));
    }, 'ft|' + lines.join('/') + w + h + size + color);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.rotation.set(-Math.PI / 2, ROTY(), 0, 'YXZ');
    return m;
  }
  function flat(o) { o.rotation.set(-Math.PI / 2, ROTY(), 0, 'YXZ'); return o; }

  // karonun üstündeki küçük parça modeli: ekran çerçevesinde (x sağa, z aşağı), tabanı y = 0
  const AX = new THREE.Vector3(1, 0, 0);
  function boxTex(w, h, d, side, draw, key) {
    const top = new THREE.MeshStandardMaterial({ map: canvasTex(Math.round(w * 8), Math.round(d * 8), (g, W, H) => { g.scale(8, 8); draw(g, w, d); }, key), roughness: 0.55 });
    const s = mat(side, { roughness: 0.55 });
    return mesh(new THREE.BoxGeometry(w, h, d), [s, s, top, s, s, s]);
  }
  function miniModel(k) {
    const G = new THREE.Group();
    const add = (o, x, y, z) => { o.position.set(x, y, z); G.add(o); return o; };
    const lead = (x0, x1, y = 1.2, z = 0) => add(alongDir(mesh(new THREE.CylinderGeometry(0.9, 0.9, Math.abs(x1 - x0), 6), METAL, false), AX), (x0 + x1) / 2, y, z);
    if (k === 'wire') {
      G.add(tube([new THREE.Vector3(-22, 2, 8), new THREE.Vector3(-13, 10, -2), new THREE.Vector3(0, 13, -7), new THREE.Vector3(13, 10, -2), new THREE.Vector3(22, 2, 8)], 2.3, mat('#e0452b', { roughness: 0.45 })));
      [-22, 22].forEach((x) => add(mesh(new THREE.CylinderGeometry(2.8, 2.8, 4, 12), mat('#8f2a1c')), x, 2, 8));
    } else if (k === 'res') {
      lead(-25, 25, 5);
      add(alongDir(mesh(new THREE.CapsuleGeometry(5.2, 16, 6, 14), mat('#e7cf9d')), AX), 0, 5.5, 0);
      ['#8b4513', '#111111', '#e0452b', '#c9a227'].forEach((c, i) => add(alongDir(mesh(new THREE.CylinderGeometry(5.45, 5.45, 2.2, 14), mat(c), false), AX), i < 3 ? -7 + i * 4.5 : 8, 5.5, 0));
    } else if (k === 'led') {
      const lm = mat('#ff3b30', { emissive: '#ff2a1a', emissiveIntensity: 0.35, roughness: 0.2 });
      add(mesh(new THREE.CylinderGeometry(7.6, 7.6, 1.6, 20), lm), 0, 0.8, 0);
      add(mesh(new THREE.CylinderGeometry(6.6, 6.6, 10, 20), lm), 0, 6.6, 0);
      add(mesh(new THREE.SphereGeometry(6.6, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), lm), 0, 11.6, 0);
      lead(-20, -7.6, 1); lead(7.6, 22, 1);
    } else if (k === 'diode') {
      lead(-25, 25, 4.5);
      add(alongDir(mesh(new THREE.CylinderGeometry(4.4, 4.4, 20, 16), mat('#232323', { roughness: 0.45 })), AX), 0, 4.5, 0);
      add(alongDir(mesh(new THREE.CylinderGeometry(4.55, 4.55, 3.4, 16), mat('#c9ccd1', { metalness: 0.5, roughness: 0.4 }), false), AX), 6.5, 4.5, 0);
    } else if (k === 'pot') {
      add(mesh(new THREE.BoxGeometry(32, 12, 22), mat('#2f6fd6', { roughness: 0.5 })), 0, 6, 0);
      add(mesh(new THREE.CylinderGeometry(8.5, 8.5, 4, 24), mat('#f4f4f0', { roughness: 0.4 })), 0, 14, 0);
      const sl = add(mesh(new THREE.BoxGeometry(2.2, 1.2, 8), mat('#2c3e50'), false), 0, 16.3, 0); sl.rotation.y = 0.6;
    } else if (k === 'bjt') {
      add(mesh(new THREE.CylinderGeometry(10, 10, 20, 24, 1, false, Math.PI / 2, Math.PI), mat('#1d1d1d', { roughness: 0.6 })), 0, 10, 2);
      add(mesh(new THREE.PlaneGeometry(20, 20), mat('#2a2a2a'), false), 0, 10, 2.02);
      [-6, 0, 6].forEach((x) => add(mesh(new THREE.BoxGeometry(1.6, 1.2, 9), METAL, false), x, 0.6, 7));
    } else if (k === 'ldr') {
      lead(-25, 25, 5);
      add(mesh(new THREE.CylinderGeometry(11, 11, 5, 28), mat('#ecd8ad')), 0, 5, 0);
      const z = mat('#b5482a');
      [-5, 0, 5].forEach((q) => add(mesh(new THREE.BoxGeometry(13, 0.6, 1.8), z, false), 0, 7.7, q));
      add(mesh(new THREE.BoxGeometry(1.8, 0.6, 5), z, false), 5.6, 7.7, -2.5); add(mesh(new THREE.BoxGeometry(1.8, 0.6, 5), z, false), -5.6, 7.7, 2.5);
    } else if (k === 'fet') {
      add(mesh(new THREE.BoxGeometry(24, 13, 7), mat('#1d1d1f', { roughness: 0.6 })), 0, 8, 2);
      add(mesh(new THREE.BoxGeometry(24, 22, 2.4), mat('#b9c0c7', { metalness: 0.7, roughness: 0.35 })), 0, 12.5, -2.5);
      [-7, 0, 7].forEach((x) => add(mesh(new THREE.BoxGeometry(2, 1.2, 9), METAL, false), x, 0.8, 9));
    } else if (k === 'buz') {
      add(mesh(new THREE.CylinderGeometry(13, 13, 13, 32), mat('#1b1b1d', { roughness: 0.5 })), 0, 6.5, 0);
      add(mesh(new THREE.TorusGeometry(9.5, 0.8, 8, 32).rotateX(Math.PI / 2), mat('#4a4f55'), false), 0, 13, 0);
      add(mesh(new THREE.CylinderGeometry(2.8, 2.8, 0.6, 16), mat('#8b8f96'), false), 0, 13.3, 0);
    } else if (k === 'mot') {
      add(mesh(new THREE.CylinderGeometry(11, 11, 16, 32), mat('#aeb6be', { metalness: 0.65, roughness: 0.35 })), 0, 8, 0);
      const fm = mat('#f0a400', { roughness: 0.4 });
      for (let i = 0; i < 3; i++) { const bl = mesh(new THREE.CapsuleGeometry(3.8, 8, 4, 12).rotateX(Math.PI / 2).scale(1, 0.2, 1).translate(0, 0, 9).rotateY(i * Math.PI * 2 / 3), fm); add(bl, 0, 20, 0); }
      add(mesh(new THREE.CylinderGeometry(2.8, 2.8, 6, 16), fm), 0, 19, 0);
    } else if (k === 'rly') {
      add(boxTex(42, 18, 26, '#1a50b8', (g, w, d) => {
        g.fillStyle = '#1f5fd6'; g.fillRect(0, 0, w, d);
        g.strokeStyle = '#fff'; g.lineWidth = 1.8; g.lineCap = 'round';
        g.beginPath(); g.moveTo(8, 4); g.lineTo(8, 10); g.lineTo(13, 10); g.moveTo(34, 4); g.lineTo(34, 10); g.lineTo(29, 10); g.moveTo(21, 3); g.lineTo(21, 5); g.lineTo(14, 9); g.stroke();
        g.strokeStyle = '#ffd34d'; g.beginPath(); g.moveTo(8, 21); for (let i = 0; i < 5; i++) g.quadraticCurveTo(10.6 + i * 5.2, 12, 13.2 + i * 5.2, 21); g.stroke();
      }, 'mini-rly'), 0, 9, 0);
    } else if (k === 'cap') {
      add(mesh(new THREE.CylinderGeometry(8.5, 8.5, 22, 24), mat('#1f418c', { roughness: 0.35 })), 0, 11, 0);
      add(mesh(new THREE.CylinderGeometry(8.65, 8.65, 22, 10, 1, true, Math.PI / 2 - 0.45, 0.9), mat('#c9d4ea'), false), 0, 11, 0);
      add(mesh(new THREE.CylinderGeometry(8, 8, 0.6, 24), METAL), 0, 22.3, 0);
    } else if (k === 'ind') {
      lead(-25, 25, 6.5);
      add(alongDir(mesh(new THREE.CylinderGeometry(6.5, 6.5, 26, 20), mat('#b87333', { metalness: 0.6, roughness: 0.35 })), AX), 0, 6.5, 0);
      for (let i = 0; i < 6; i++) add(alongDir(mesh(new THREE.TorusGeometry(6.6, 0.9, 6, 20).rotateX(Math.PI / 2), mat('#7a4a1e'), false), AX), -13 + (i + 0.5) * 26 / 6, 6.5, 0);
    } else if (k === 'vdc') {
      add(boxTex(36, 14, 26, '#2c3238', (g, w, d) => {
        g.fillStyle = '#2c3238'; g.fillRect(0, 0, w, d);
        g.fillStyle = '#0b0d0e'; roundRect(g, 3, 5, w - 6, d - 10, 2.5); g.fill();
        g.fillStyle = '#7dff9e'; g.font = '800 11px "Share Tech Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('5V', w / 2, d / 2 + 0.5);
      }, 'mini-vdc'), 0, 7, 0);
    } else if (k === 'sig') {
      add(boxTex(40, 14, 28, '#e4e4de', (g, w, d) => {
        g.fillStyle = '#f4f4f0'; g.fillRect(0, 0, w, d);
        g.strokeStyle = '#2c3e50'; g.lineWidth = 1.8; g.lineJoin = 'round'; g.beginPath();
        for (let x = 0; x <= 28; x += 0.5) { const X = w / 2 - 14 + x, Y = d / 2 - Math.sin((x / 28) * Math.PI * 2) * 7; x ? g.lineTo(X, Y) : g.moveTo(X, Y); }
        g.stroke();
      }, 'mini-sig'), 0, 7, 0);
    } else if (k === 'sw') {
      add(boxTex(24, 11, 24, '#3b4047', (g, w, d) => {
        g.fillStyle = '#4a5058'; g.fillRect(0, 0, w, d);
        g.fillStyle = '#fff'; g.font = '800 11px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('0/1', w / 2, d / 2 + 0.5);
      }, 'mini-sw'), 0, 5.5, 0);
    } else if (k === 'btn') {
      add(mesh(new THREE.BoxGeometry(20, 9, 20), mat('#2b2b2b', { roughness: 0.6 })), 0, 4.5, 0);
      add(mesh(new THREE.CylinderGeometry(6, 6, 5, 20), mat('#e0452b', { roughness: 0.35 })), 0, 11.5, 0);
    } else if (k === 'ic') {
      for (let i = 0; i < 4; i++) [-1, 1].forEach((s) => add(mesh(new THREE.BoxGeometry(2.6, 5, 4), METAL, false), -12 + i * 8, 2.5, s * 11));
      add(boxTex(42, 8, 20, '#1d1f22', (g, w, d) => {
        g.fillStyle = '#1d1f22'; g.fillRect(0, 0, w, d);
        g.fillStyle = '#3e4349'; g.beginPath(); g.arc(0, d / 2, 4, -Math.PI / 2, Math.PI / 2); g.fill();
        g.fillStyle = '#e8eaec'; g.font = '600 7px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('74LS08', w / 2 + 2, d / 2 + 0.5);
      }, 'mini-ic'), 0, 7, 0);
    } else if (k === 'seg') {
      add(boxTex(28, 10, 36, '#19191b', (g, w, d) => {
        g.fillStyle = '#19191b'; g.fillRect(0, 0, w, d);
        const cx = w / 2 - 1, cy = d / 2, s = 0.42;
        g.strokeStyle = '#ff3b30'; g.lineCap = 'round'; g.lineWidth = 2.6;
        for (const [[x1, y1], [x2, y2]] of Object.values(SEGG)) { g.beginPath(); g.moveTo(cx + x1 * s, cy + y1 * s); g.lineTo(cx + x2 * s, cy + y2 * s); g.stroke(); }
      }, 'mini-seg'), 0, 5, 0);
    }
    return G;
  }

  // tepsiler: her araç masada yatan düz bir tuş; basınca aşağı ezilir, seçiliyken yarı basılı kalır ve sarı çerçeve yanar
  const trayG = new THREE.Group();
  scene.add(trayG);
  st.tiles = {}; st.trayKey = '';
  function buildTrays() {
    shade('trays'); fitSun();
    trayG.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    trayG.clear(); st.tiles = {};
    const Lo = layout(), ry = ROTY(), { TW, TH } = tsz(), ks = TW / 80;
    const capSide = mat('#c3ccd4', { roughness: 0.5 });
    Lo.tiles.forEach(({ k, u, v }) => {
      const G = new THREE.Group(); G.position.copy(L(u, v, MY)); G.rotation.y = ry;
      const sock = mesh(new THREE.BoxGeometry(TW + 8, 4, TH + 8), mat('#0b1c29', { roughness: 0.9 }), false); sock.position.y = 2;
      const hi = mesh(new THREE.BoxGeometry(TW + 14, 2.4, TH + 14), new THREE.MeshBasicMaterial({ color: '#ffd34d' }), false); hi.position.y = 1.2; hi.visible = false;
      const topTex = canvasTex(TW * 6, TH * 6, (g) => {
        g.scale(6, 6);
        g.fillStyle = '#eef3f6'; roundRect(g, 1, 1, TW - 2, TH - 2, 7); g.fill();
        g.strokeStyle = '#b6c4cf'; g.lineWidth = 1; g.stroke();
        g.fillStyle = '#d9e2e8'; g.fillRect(6, TH - 23, TW - 12, 0.8);
        let fs = 13; g.font = `800 ${fs}px Archivo, system-ui, sans-serif`;
        while (g.measureText(tx(TNAME[k])).width > TW - 8 && fs > 7) { fs -= 0.5; g.font = `800 ${fs}px Archivo, system-ui, sans-serif`; }
        g.fillStyle = '#123047'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(tx(TNAME[k]), TW / 2, TH - 11);
        if (ACTS.includes(k)) {
          // çöp kutusu simgesi; seçileni kaldırda üstünde tek parça işareti
          const cx = TW / 2, cy = (TH - 23) / 2 + 2, col = k === 'clear' ? '#c0392b' : '#123047';
          g.strokeStyle = col; g.lineWidth = 2.6; g.lineCap = 'round'; g.lineJoin = 'round';
          g.beginPath(); g.moveTo(cx - 13, cy - 11); g.lineTo(cx + 13, cy - 11); g.moveTo(cx - 4, cy - 11); g.lineTo(cx - 4, cy - 15); g.lineTo(cx + 4, cy - 15); g.lineTo(cx + 4, cy - 11);
          g.moveTo(cx - 9, cy - 11); g.lineTo(cx - 7, cy + 15); g.lineTo(cx + 7, cy + 15); g.lineTo(cx + 9, cy - 11);
          if (k === 'clear') { g.moveTo(cx - 3, cy - 5); g.lineTo(cx - 3, cy + 9); g.moveTo(cx + 3, cy - 5); g.lineTo(cx + 3, cy + 9); }
          g.stroke();
          if (k === 'delsel') { g.beginPath(); g.moveTo(cx - 4, cy - 2); g.lineTo(cx + 4, cy + 6); g.moveTo(cx + 4, cy - 2); g.lineTo(cx - 4, cy + 6); g.stroke(); }
        }
      }, 'tile' + k + TW + TH + I18N.lang);
      const topM = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.6 });
      const cap = mesh(new THREE.BoxGeometry(TW, 8, TH), [capSide, capSide, topM, capSide, capSide, capSide]);
      const mdl = ACTS.includes(k) ? new THREE.Group() : miniModel(k); mdl.scale.setScalar(ks);
      const key = new THREE.Group(); key.add(cap, mdl);
      G.add(sock, hi, key);
      G.traverse((o) => { o.userData.tile = k; });
      trayG.add(G);
      st.tiles[k] = { key, cap, mdl, hi, ks, topM, on: null, cur: 0, down: false, until: 0 };
      pressTile(st.tiles[k], 0);
    });
    Lo.heads.forEach((h) => {
      const t = flatText(h.lines, h.w, h.lines.length * 19 + 8, 16, '#dfeaf3');
      t.position.copy(L(h.u, h.v, MY + 0.3)); trayG.add(t);
    });
  }
  function pressTile(t, p) {
    // p = 0 yukarıda, 1 tam basılı: tuş aşağı iner ve ezilir, üstündeki model de onunla iner
    const s = 1 - 0.5 * p;
    t.key.position.y = 4 - 2.5 * p;
    t.cap.scale.y = s; t.cap.position.y = 4 * s;
    t.mdl.position.set(0, 8 * s, -9 * t.ks);
  }
  function animTiles(now) {
    const tool = B.ui.tool;
    for (const k in st.tiles) {
      const t = st.tiles[k], sel = tool === k;
      // kamera modunda tuşlar soluk ve çalışmaz; seçileni kaldır sadece bir şey seçiliyken parlak
      const on = st.mode === 'move' && (k !== 'delsel' || (B.ui.ss && B.ui.ss.size > 0));
      if (on !== t.on) { t.on = on; t.topM.color.set(on ? '#ffffff' : '#7f8c96'); need(); }
      const tgt = t.down || now < t.until ? 1 : sel ? 0.45 : 0;
      if (Math.abs(tgt - t.cur) > 0.002) { t.cur += (tgt - t.cur) * 0.35; pressTile(t, t.cur); shade('trays'); }
      if (t.hi.visible !== sel) { t.hi.visible = sel; need(); }
    }
  }

  // ---------- osiloskop ----------
  function scopeLocal(x, y, z) { const Lo = layout(); return instAt(Lo.su, Lo.v0 + SL / 2)(x, y, z); }
  const SCR_W = 400, SCR_H = 304;
  const scr = { cv: document.createElement('canvas'), off: document.createElement('canvas'), tex: null, t: 0, dirty: true };
  scr.cv.width = SCR_W; scr.cv.height = SCR_H;
  scr.tex = new THREE.CanvasTexture(scr.cv); scr.tex.colorSpace = THREE.SRGBColorSpace; scr.tex.anisotropy = 4;
  function drawScr() {
    const g = scr.cv.getContext('2d');
    g.fillStyle = '#08130e'; g.fillRect(0, 0, SCR_W, SCR_H);
    let txt = [];
    try { txt = B.drawScopeTo(scr.off, SCR_W, SCR_H - 56) || []; g.drawImage(scr.off, 0, 0); } catch (err) { /* ekran boş kalsın */ }
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, SCR_H - 56, SCR_W, 56);
    const lb = B.scopeLabels ? B.scopeLabels() : { td: '', vd: '' };
    g.font = '600 20px "Share Tech Mono", monospace'; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillStyle = '#9fe0b5'; g.fillText(lb.td, 10, SCR_H - 40); g.textAlign = 'right'; g.fillText(lb.vd, SCR_W - 10, SCR_H - 40);
    g.textAlign = 'left';
    const ch = txt.filter((t) => /^CH/.test(t)).map((t) => t.split(' · ')[0]);
    if (!ch.length) { g.fillStyle = '#9fb0bc'; g.fillText(tx('Uç takılı değil'), 10, SCR_H - 16); }
    ch.slice(0, 2).forEach((t, i) => { g.fillStyle = t.startsWith('CH1') ? '#f2c230' : '#22c3e6'; g.fillText(t.length > 17 ? t.slice(0, 17) + '…' : t, 10 + i * 196, SCR_H - 16); });
    scr.tex.needsUpdate = true;
  }
  function scopeModel() {
    const k = 4;
    const tex = canvasTex(SW * k, SL * k, (g) => {
      g.scale(k, k);
      g.fillStyle = '#c9d0d6'; g.fillRect(0, 0, SW, SL);
      g.fillStyle = '#2b3138'; roundRect(g, 3, 3, SW - 6, SL - 6, 7); g.fill();
      g.fillStyle = '#11161b'; roundRect(g, 6, 6, 108, 84, 4); g.fill();
      [['TIME/DIV', 28], ['VOLTS/DIV', 62]].forEach(([t, y]) => {
        g.fillStyle = '#16191c'; g.beginPath(); g.arc(132, y, 10, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#d7dde2'; g.lineWidth = 2; g.beginPath(); g.moveTo(132, y); g.lineTo(132 + 6, y - 6); g.stroke();
        g.fillStyle = '#d7dde2'; g.font = '700 6px Archivo, sans-serif'; g.textAlign = 'center'; g.fillText(t, 132, y - 14);
      });
      [['CH1', '#f2c230', 30], ['CH2', '#22c3e6', 72]].forEach(([t, c, x]) => {
        g.fillStyle = c; g.beginPath(); g.arc(x, 104, 7, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#000'; g.beginPath(); g.arc(x, 104, 3, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#e8eef2'; g.font = '800 8px Archivo, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(t, x + 10, 104.5);
      });
    }, 'scopeTop4');
    const side = mat('#c9d0d6', { roughness: 0.6 });
    const box = mesh(new THREE.BoxGeometry(SW, SH, SL), [side, side, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }), side, side, side]);
    box.position.copy(scopeLocal(0, MY + SH / 2, 0)); box.rotation.y = ROTY();
    box.userData.scope = true;
    partsG.add(box);
    const screen = flat(new THREE.Mesh(new THREE.PlaneGeometry(104, 80), new THREE.MeshBasicMaterial({ map: scr.tex })));
    screen.position.copy(scopeLocal(-75 + 60, MY + SH + 0.15, -60 + 48));
    screen.userData.scope = true;
    partsG.add(screen);
    drawScr();
    const jy = MY + SH + 1;
    return { ch1: scopeLocal(30 - 75, jy, 104 - 60), ch2: scopeLocal(72 - 75, jy, 104 - 60) };
  }

  // ---------- uyarı kartları ----------
  const SEVC = { burn: '#ff5a3c', trip: '#ff5a3c', warn: '#ffb020', info: '#4aa8ff', ok: '#53e08a' };
  function cardItems() {
    const msgs = (B.ui && B.ui.msgs) || [];
    if (msgs.length <= 4) return msgs.map((m, i) => ({ m, i }));
    return [...msgs.slice(0, 3).map((m, i) => ({ m, i })), { more: msgs.length - 3 }];
  }
  function cards() {
    const Lo = layout(), w = Lo.cw;
    cardItems().forEach((it, j) => {
      const col = it.more ? '#9fb0bc' : SEVC[it.m.sev] || '#4aa8ff';
      const title = it.more ? tx`+${it.more} uyarı daha` : it.m.title;
      const tex = canvasTex(w * 4, CARD_H * 4, (g) => {
        g.scale(4, 4);
        g.fillStyle = 'rgba(9,26,38,.92)'; roundRect(g, 0.5, 0.5, w - 1, CARD_H - 1, 6); g.fill();
        g.strokeStyle = col; g.lineWidth = 1; g.stroke();
        g.fillStyle = col; roundRect(g, 0.5, 0.5, 7, CARD_H - 1, 3); g.fill();
        g.fillStyle = '#ffffff'; g.textBaseline = 'middle'; g.textAlign = 'left';
        let fs = 14; g.font = `800 ${fs}px Archivo, system-ui, sans-serif`;
        while (g.measureText(title).width > w - 70 && fs > 9) { fs -= 0.5; g.font = `800 ${fs}px Archivo, system-ui, sans-serif`; }
        let t = title; while (g.measureText(t).width > w - 70 && t.length > 4) t = t.slice(0, -2);
        g.fillText(t === title ? t : t + '…', 16, CARD_H / 2 + 1);
        g.fillStyle = '#cfe0ee'; g.font = '700 11px Archivo, system-ui, sans-serif'; g.textAlign = 'right'; g.fillText(tx('Ayrıntı ›'), w - 10, CARD_H / 2 + 1);
      }, 'card|' + col + title + w);
      const m = flat(new THREE.Mesh(new THREE.PlaneGeometry(w, CARD_H), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })));
      m.position.copy(L(Lo.cu, Lo.cv0 + j * (CARD_H + CARD_G) + CARD_H / 2, MY + 0.4));
      m.userData.msg = it.more ? 'more' : it.i;
      partsG.add(m);
    });
  }
  const msgBox = host.querySelector('#v3dMsg');
  function showMsg(i) {
    const msgs = B.ui.msgs || [];
    const one = (m) => `<h3 style="color:${SEVC[m.sev] || '#4aa8ff'}">${m.title}</h3><p>${m.body}</p>`;
    const list = i === 'more' ? msgs.slice(3) : msgs[i] ? [msgs[i]] : [];
    if (!list.length) return;
    msgBox.innerHTML = list.map(one).join('') + '<button class="btn" data-close>' + tx('Tamam') + '</button>';
    msgBox.style.borderLeft = '6px solid ' + (SEVC[list[0].sev] || '#4aa8ff');
    helpBox.hidden = true; helpBtn.setAttribute('aria-expanded', false);
    msgBox.hidden = false;
    const b = msgBox.querySelector('button'); if (b) b.focus({ preventScroll: true });
  }
  const helpBox = host.querySelector('#v3dHelp'), helpBtn = host.querySelector('#v3dHelpB');

  // ---------- üstteki seçenek şeridi ----------
  // 2D'deki araç seçeneklerinin (değer, renk, model) kopyası. Değişiklikler 2D'deki asıl kutulara aktarılır,
  // böylece parçalar 2D'de nasıl takılıyorsa 3D'de de aynı kurallarla takılır.
  const optsEl = host.querySelector('#v3dOpts');
  let optsKey = '';
  const srcCtrls = () => [...document.querySelectorAll('#opts select,#opts input,#opts button')];
  function syncOpts() {
    const tool = B.ui.tool;
    if (!st.open || tool === 'select') { optsEl.hidden = true; optsKey = ''; return; }
    const src = document.getElementById('opts'), hint = document.getElementById('hint');
    const name = (B.TOOLS.find((t) => t[0] === tool) || [0, tool])[1];
    const key = tool + '|' + src.innerHTML + '|' + hint.textContent;
    optsEl.hidden = false;
    if (key !== optsKey) {
      optsKey = key;
      const row = document.createElement('div'); row.className = 'v3d-orow';
      const b = document.createElement('b'); b.textContent = name; row.appendChild(b);
      const clone = src.cloneNode(true);
      clone.querySelectorAll('select,input,button').forEach((el, i) => { el.dataset.src = i; });
      clone.querySelectorAll('#ktGo').forEach((el) => el.remove());
      clone.querySelectorAll('*').forEach((el) => {
        if (el.id) el.id = 'v3o-' + el.id;
        if (el.htmlFor) el.htmlFor = 'v3o-' + el.htmlFor;
        [...el.attributes].forEach((a) => { if (a.name.startsWith('data-') && a.name !== 'data-src') el.removeAttribute(a.name); });
      });
      row.append(...clone.childNodes);
      const done = document.createElement('button'); done.className = 'btn'; done.dataset.v3o = 'done'; done.textContent = tx('Bitti'); row.appendChild(done);
      const p = document.createElement('p'); p.className = 'v3d-ohint'; p.textContent = hint.textContent; p.title = tx('Dokununca tamamı görünür');
      p.addEventListener('click', () => p.classList.toggle('open'));
      optsEl.replaceChildren(row, p);
    }
    const S0 = srcCtrls();
    optsEl.querySelectorAll('select[data-src]').forEach((el) => { const s = S0[+el.dataset.src]; if (s && document.activeElement !== el && el.value !== s.value) el.value = s.value; });
  }
  optsEl.addEventListener('change', (e) => {
    const el = e.target.closest('[data-src]'); if (!el) return;
    const s = srcCtrls()[+el.dataset.src]; if (!s) return;
    s.value = el.value; s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  optsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.v3o === 'done') { B.setTool('select'); return; }
    if (b.dataset.src !== undefined) { const s = srcCtrls()[+b.dataset.src]; if (s) s.click(); }
  });
  // render() bu olayı 2D seçenekleri yazmadan önce yollar: şeridi bir sonraki adımda güncelle
  const undoBtn = host.querySelector('#v3dUndo'), redoBtn = host.querySelector('#v3dRedo');
  function syncUndo() { undoBtn.disabled = !B.canUndo(); redoBtn.disabled = !B.canRedo(); }
  window.addEventListener('sdm-render', () => { if (st.open) Promise.resolve().then(() => { syncOpts(); syncUndo(); }); });
  // multimetre ölçüm alanının solunda durur; telefonda (yan görünüm) yerleşimle birlikte 90° döner ki yazılar düz okunsun
  function meterLocal(x, y, z) { const Lo = layout(); return instAt(Lo.mu, Lo.v0 + ML / 2)(x, y, z); }
  function meterPos() { return meterLocal(0, MY, 0); }
  function meterModel() {
    const c = meterPos(), m = B.S.meter, rd = B.dmmRead();
    const mi = Math.max(0, MODES.findIndex((x) => x[0] === m.mode));
    const k = 4, W = MW * k, L = ML * k;
    const tex = new THREE.CanvasTexture((() => {
      const cv = document.createElement('canvas'); cv.width = W; cv.height = L;
      const g = cv.getContext('2d');
      g.fillStyle = '#f2b705'; g.fillRect(0, 0, W, L);
      g.fillStyle = '#2b2f33'; roundRect(g, 14, 14, W - 28, L - 28, 26); g.fill();
      // ekran
      g.fillStyle = '#9fb48e'; roundRect(g, 34, 40, W - 68, 150, 14); g.fill();
      g.fillStyle = '#1b2414'; g.textAlign = 'right'; g.textBaseline = 'alphabetic';
      g.font = '700 78px "Share Tech Mono", monospace';
      g.fillText(m.mode === 'off' ? '' : rd.big || '', W - 92, 158);
      g.font = '700 38px Archivo, sans-serif'; g.fillText(rd.unit || '', W - 46, 160);
      g.textAlign = 'left'; g.font = '600 26px Archivo, sans-serif'; g.fillText(tx(MODES[mi][1]), 50, 74);
      // kademe anahtarı
      const cx = W / 2, cy = 380, R = 78;
      MODES.forEach(([, lab], i) => {
        const a = -Math.PI / 2 + (i - (MODES.length - 1) / 2) * 0.5;
        g.fillStyle = i === mi ? '#ffd34d' : '#d7dde2'; g.font = (i === mi ? '800 ' : '600 ') + '22px Archivo, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(tx(lab), cx + Math.cos(a) * (R + 40), cy + Math.sin(a) * (R + 40) + 18);
      });
      g.fillStyle = '#16191c'; g.beginPath(); g.arc(cx, cy + 18, R, 0, Math.PI * 2); g.fill();
      const a = -Math.PI / 2 + (mi - (MODES.length - 1) / 2) * 0.5;
      g.strokeStyle = '#ffd34d'; g.lineWidth = 16; g.lineCap = 'round'; g.beginPath();
      g.moveTo(cx - Math.cos(a) * 40, cy + 18 - Math.sin(a) * 40); g.lineTo(cx + Math.cos(a) * (R - 10), cy + 18 + Math.sin(a) * (R - 10)); g.stroke();
      // girişler
      [['COM', '#1c1c1c', W * 0.33], ['VΩmA', '#d8321f', W * 0.67]].forEach(([t, col, x]) => {
        g.fillStyle = col; g.beginPath(); g.arc(x, L - 110, 30, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#000'; g.beginPath(); g.arc(x, L - 110, 13, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#d7dde2'; g.font = '600 24px Archivo, sans-serif'; g.textAlign = 'center'; g.fillText(t, x, L - 55);
      });
      return cv;
    })());
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const side = mat('#f2b705', { roughness: 0.6 });
    const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 });
    const box = mesh(new THREE.BoxGeometry(MW, MH, ML), [side, side, top, side, side, side]);
    box.position.set(c.x, MY + MH / 2, c.z);
    if (st.face) box.rotation.y = Math.PI / 2;
    box.userData.meter = true; box.userData.tex = tex;
    partsG.add(box);
    const jy = MY + MH + 1, jz = ML / 2 - 110 / k;
    return { red: meterLocal(MW * 0.17, jy, jz), black: meterLocal(-MW * 0.17, jy, jz) };
  }

  // prob: q bir delikse ucu oraya takılı; null ise multimetrenin yanında masada yatar
  const probeG = {};
  // parmakla kolay tutulsun diye probun etrafında görünmeyen kalın bir tutma alanı
  const HITMAT = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  // at: prob elde taşınıyorsa parmağın altındaki nokta (prob havada, deliğe takılı değil)
  function probe(k, q = B.getProbe(k), jacks = st.jacks, at = null) {
    if (probeG[k]) { probeG[k].traverse((o) => o.geometry && o.geometry.dispose()); partsG.remove(probeG[k]); probeG[k] = null; }
    const isDmm = k === 'red' || k === 'black';
    const [col, lab] = B.PROBES[k];
    const m = mat(col, { roughness: 0.4 });
    const G = new THREE.Group();
    let top, topDir;
    if (q || at) {
      const x = q ? B.hx(q.c) : at.x, z = q ? B.hy(q.r) : at.z, L = q ? 0 : 16; // elde taşınırken biraz havada
      const tip = mesh(new THREE.CylinderGeometry(0.9, 0.9, 10, 8), METAL); tip.position.set(x, 3 + L, z);
      const rod = mesh(new THREE.CylinderGeometry(3.4, 3.4, 44, 16), m);
      rod.position.set(x - 6, 30 + L, z + 6); rod.rotation.set(0.2, 0, 0.2);
      const guard = mesh(new THREE.CylinderGeometry(5.5, 5.5, 3, 16), m); guard.position.set(x - 2.2, 9.5 + L, z + 2.2); guard.rotation.copy(rod.rotation);
      const lb = label(lab, col, '#fff', 11); lb.position.set(x - 8, 66 + L, z + 8);
      G.add(tip, rod, guard, lb);
      top = new THREE.Vector3(x - 10, 52 + L, z + 10);
      topDir = new THREE.Vector3(-0.2, 1, 0.2).normalize(); // sapın doğrultusu
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 60, 8), HITMAT); hit.position.copy(rod.position); hit.rotation.copy(rod.rotation); G.add(hit);
    } else {
      // masada yatan prob: multimetre uçları multimetrenin iki yanında, osiloskop uçları osiloskobun sağında
      const loc = isDmm ? meterLocal : scopeLocal;
      const dx = k === 'red' ? MW / 2 + 22 : k === 'black' ? -MW / 2 - 22 : SW / 2 + (k === 'ch1' ? 20 : 46);
      const base = loc(dx, MY + 3.6, -10), fwd = loc(dx, MY + 3.6, -11).sub(base).normalize();
      const rod = alongDir(mesh(new THREE.CylinderGeometry(3.4, 3.4, 44, 16), m), fwd);
      rod.position.copy(base);
      const tip = alongDir(mesh(new THREE.CylinderGeometry(0.9, 0.9, 12, 8), METAL), fwd);
      tip.position.copy(base).addScaledVector(fwd, 28);
      G.add(rod, tip);
      top = base.clone().addScaledVector(fwd, -22);
      topDir = fwd.clone().negate();
      const hit = alongDir(new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 70, 8), HITMAT), fwd); hit.position.copy(base).addScaledVector(fwd, 6); G.add(hit);
    }
    let end;
    if (jacks && jacks[k]) end = jacks[k];
    else end = top.clone().add(new THREE.Vector3(-90, -66, 250));
    // kablo: probun sapından sapın doğrultusunda çıkar, yumuşak bir kavisle iner, girişteki fişe dik oturur (kırılma yok)
    const up = new THREE.Vector3(0, 1, 0), PLUG = 9;
    const plugTop = end.clone().addScaledVector(up, PLUG);
    const kb = THREE.MathUtils.clamp(top.distanceTo(plugTop) * 0.4, 18, 70);
    const bez = new THREE.CubicBezierCurve3(top, top.clone().addScaledVector(topDir, kb), plugTop.clone().addScaledVector(up, kb), plugTop);
    // eşit aralıklı noktalar: fizik çözümünde kabloların birbirinin içinden kaçmaması için sık olmalı
    const cpts = bez.getSpacedPoints(THREE.MathUtils.clamp(Math.ceil(bez.getLength() / 2.5), 24, 220));
    if (jacks && jacks[k]) { // girişe takılı muz fiş
      const plug = mesh(new THREE.CylinderGeometry(3, 3.4, PLUG, 16), mat(col, { roughness: 0.35 }));
      plug.position.copy(end).addScaledVector(up, PLUG / 2);
      G.add(plug);
    }
    // akış halkaları kablonun tam kavisini izlesin diye: uçtan kabloya, kablo boyunca girişe kadar olan noktalar
    const tipP = q || at ? new THREE.Vector3(q ? B.hx(q.c) : at.x, (q ? 3 : 19), q ? B.hy(q.r) : at.z) : null;
    st.cRest = st.cRest || {};
    st.cRest[k] = { pts: cpts, m, G, tipP, end };
    G.traverse((o) => { o.userData.probe = k; });
    partsG.add(G); probeG[k] = G;
    drawCables();
  }
  // bütün prob kabloları birlikte çözülür: birbirine, devre kablolarına, parçalara ve breadboard'a değer, iç içe geçmez
  function drawCables() {
    const ks = Object.keys(probeG).filter((k) => probeG[k] && st.cRest && st.cRest[k] && st.cRest[k].G === probeG[k]);
    // sadece prob kablolarının yakınındaki devre kablosu noktaları (telefonda sürüklerken hızlı kalsın)
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
    ks.forEach((k) => st.cRest[k].pts.forEach((q) => { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); z0 = Math.min(z0, q.z); z1 = Math.max(z1, q.z); }));
    const fixed = [].concat(...(st.wirePts || [])).filter((q) => q.x > x0 - 30 && q.x < x1 + 30 && q.y > y0 - 30 && q.y < y1 + 30 && q.z > z0 - 30 && q.z < z1 + 30);
    const obs = [...(st.obs || []), { x0: 0, x1: B.BW(), z0: 0, z1: 348, y0: -14, y1: 0 }];
    const sol = solveCables(ks.map((k) => ({ pts: st.cRest[k].pts, r: 1.6 })), fixed, obs);
    st.cable = {};
    ks.forEach((k, i) => {
      const c = st.cRest[k], pts = sol[i];
      if (c.mesh) { c.mesh.geometry.dispose(); c.G.remove(c.mesh); }
      c.mesh = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), Math.min(440, pts.length * 2), 1.6, 8, false), c.m);
      c.mesh.userData.probe = k;
      c.G.add(c.mesh);
      st.cable[k] = c.tipP ? [c.tipP, ...pts, c.end] : null;
    });
  }

  // ---------- akış: akım yönünde kayan küçük toplar ----------
  // Hız akımla artar. Kısa devre yolunda toplar kırmızı, sık ve çok hızlıdır; yol kırmızı yanıp söner.
  const FLOW_MAX = 900;
  const flowOk = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.2, 6, 18), new THREE.MeshBasicMaterial({ color: '#ffe14d' }), FLOW_MAX);
  const flowBad = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.26, 6, 18), new THREE.MeshBasicMaterial({ color: '#ff2a1a' }), FLOW_MAX);
  // voltmetrenin çok küçük akımı (≈0,5 µA): daha ince, soluk, seyrek ve yavaş halkalar
  const flowTiny = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.14, 6, 18), new THREE.MeshBasicMaterial({ color: '#ffe14d', transparent: true, opacity: 0.75 }), FLOW_MAX);
  [flowOk, flowBad, flowTiny].forEach((m) => { m.count = 0; m.frustumCulled = false; m.renderOrder = 5; scene.add(m); });
  st.flow = []; st.flowGlow = [];
  // akış halkaları kabloyu ve parçayı dışarıdan sarar: h gövde ekseninin yüksekliği, R gövdeyi saran halkanın yarıçapı
  const LEADH = { ldr: 10, buz: 8, mot: 10, res: 8, led: 16, cap: 14, ind: 8, vdc: 10, diode: 7, btn: 9 };
  const BODYR = { ldr: 11, buz: 13.5, mot: 14, res: 6.6, led: 9.5, cap: 10, ind: 8.6, vdc: 13, diode: 5.4, btn: 12.5 };
  function buildFlow() {
    st.flow = []; st.flowGlow = [];
    const S = B.S;
    if (!B.flow) return;
    // koruma kısa devrede gücü keser; o zaman kısa devre anındaki akımlarla sadece kısa devre yolunu göster
    const onlyShort = !S.supply.on && B.ui.short && B.ui.shortRes;
    const res = onlyShort ? B.ui.shortRes : B.ui.res;
    if ((!S.supply.on && !onlyShort) || !res || !res.parts) return;
    const bad = new Set([...(B.ui.danger || []), ...((B.ui.short && B.ui.short.ids) || [])]);
    const keep = (id) => !onlyShort || bad.has(id);
    // voltmetre ~10 MΩ gibi davranır: içinden ve onunla seri parçalardan çok küçük bir akım geçer (2D'dekiyle aynı kurallar)
    const mt = S.meter, vm = !onlyShort && mt.mode === 'V' && mt.red && mt.black && res.meter && Math.abs(res.meter.v || 0) >= 0.1 ? res.meter.v * 1e-7 : 0;
    const flows = (i) => Math.abs(i) >= 1e-5 || (vm && Math.abs(i) >= Math.max(1e-7, Math.abs(vm) * 0.5));
    // rad(nokta): o noktada halkanın yarıçapı (kabloyu ya da gövdeyi dışarıdan saracak kadar)
    const add = (pts, i, hz, rad = () => WIRE_R + 1, tiny = false) => {
      if (pts.length < 2) return;
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const len = curve.getLength();
      if (len < 1) return;
      // tiny === 'meter': multimetrenin kablolarındaki halkalar, çok yavaş ve daha da seyrek
      const spd = tiny === 'meter' ? 2 : tiny ? 7 * 1.3 : (18 + 32 * Math.log10(1 + Math.abs(i) / 1e-4)) * 1.3 * (hz ? 3 : 1);
      const n = Math.max(tiny ? 1 : 2, Math.min(70, Math.floor(len / (tiny === 'meter' ? 84 : tiny ? 42 : hz ? 6 : 14))));
      const samp = curve.getSpacedPoints(Math.max(8, Math.ceil(len / 2)));
      st.flow.push({ samp, rad: samp.map(rad), spd, len, n, hz, tiny });
      if (hz) { // kısa devre yolunun etrafında yanıp sönen kırmızı parıltı
        const g = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, Math.ceil(len / 4)), 4.2, 8, false),
          new THREE.MeshBasicMaterial({ color: '#ff2a1a', transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
        partsG.add(g); st.flowGlow.push(g);
      }
    };
    // kablolar: fizikle çözülmüş eğrinin üstünden
    st.wires.forEach((w, k) => {
      const d = res.parts[w.id]; if (!keep(w.id) || !d || !flows(d.i)) return;
      let pts = [...st.wirePts[k], w.b.clone().setY(1.2)];
      if (d.i < 0) pts = pts.reverse();
      add(pts, d.i, bad.has(w.id), undefined, Math.abs(d.i) < 1e-5);
    });
    // iki bacaklı parçalar: bacaktan yukarı, gövdenin içinden, öbür bacaktan aşağı
    for (const p of S.parts) {
      if (!LEADH[p.type] || p.burnt) continue;
      const d = res.parts[p.id]; if (!keep(p.id) || !d || !flows(d.i)) continue;
      const fwd = p.type === 'vdc' ? d.i < 0 : d.i > 0;
      const A = fwd ? p.a : p.b, Bq = fwd ? p.b : p.a, h = LEADH[p.type];
      const a = new THREE.Vector3(B.hx(A.c), 1.5, B.hy(A.r)), b = new THREE.Vector3(B.hx(Bq.c), 1.5, B.hy(Bq.r));
      const mid = a.clone().lerp(b, 0.5).setY(h), half = Math.min(14, a.distanceTo(b) * 0.3), R = BODYR[p.type];
      add([a, a.clone().setY(h), mid, b.clone().setY(h), b], d.i, bad.has(p.id),
        (q) => (Math.hypot(q.x - mid.x, q.z - mid.z) < half && q.y > h * 0.6 ? R : 1.8), Math.abs(d.i) < 1e-5);
    }
    // potansiyometre: 1. bacak ile sürgü (orta bacak) arası ve sürgü ile 3. bacak arası, mavi gövdenin içinden
    for (const p of S.parts) {
      if (p.type !== 'pot' || p.burnt) continue;
      const d = res.parts[p.id]; if (!keep(p.id) || !d) continue;
      // gövde bacakların üstünü örttüğü için yol gövdenin ön yüzünden geçer
      const z0 = B.hy(p.a.r), zf = z0 + 8.5, X = (c) => new THREE.Vector3(B.hx(c), 1.5, z0), w = p.a.c + 1;
      [[p.a.c, w, d.i12 || 0], [w, p.b.c, d.i23 || 0]].forEach(([u, v, i]) => {
        if (!flows(i)) return;
        const a = X(i > 0 ? u : v), b = X(i > 0 ? v : u);
        add([a, a.clone().setY(3).setZ(zf), a.clone().setY(11).setZ(zf), b.clone().setY(11).setZ(zf), b.clone().setY(3).setZ(zf), b], i, bad.has(p.id),
          () => 1.8, Math.abs(i) < 1e-5);
      });
    }
    // MOSFET: akım drain'den source'a; röle: bobinden ve kapalı olan kontaktan geçer
    for (const p of S.parts) {
      if ((p.type !== 'fet' && p.type !== 'rly') || p.burnt) continue;
      const d = res.parts[p.id]; if (!keep(p.id) || !d) continue;
      const go = (a, b, i, h, dz) => {
        if (!flows(i)) return;
        let pts = [a, a.clone().setY(h).setZ(a.z + dz), b.clone().setY(h).setZ(b.z + dz), b];
        pts.splice(1, 0, a.clone().setY(h * 0.5).setZ(a.z + dz)); pts.splice(4, 0, b.clone().setY(h * 0.5).setZ(b.z + dz));
        if (i < 0) pts = pts.reverse();
        add(pts, i, bad.has(p.id), () => 1.7, Math.abs(i) < 1e-5);
      };
      if (p.type === 'fet') {
        const T = B.fetOf(p), Q = (k) => new THREE.Vector3(B.hx(p.a.c + T.legs.indexOf(k)), 1.5, B.hy(p.a.r));
        go(Q('D'), Q('S'), d.id || 0, 9, T.pmax > 1 ? 3 : 2);
      } else {
        const R = B.RLY.pins, Q = (k) => new THREE.Vector3(B.hx(p.a.c + R[k][1]), 1.5, B.hy(R[k][0]));
        go(Q('B1'), Q('B2'), d.i || 0, 8, 15); go(Q('COM'), Q(d.on ? 'NA' : 'NK'), d.ic || 0, 8, -15);
      }
    }
    // transistör: baz akımı B→E, kollektör akımı C→E, gövdenin içinden
    for (const p of S.parts) {
      if (p.type !== 'bjt' || p.burnt) continue;
      const d = res.parts[p.id]; if (!keep(p.id) || !d) continue;
      const T = (B.BJTS && B.BJTS[p.model]) || { legs: 'CBE' }, s = T.pnp ? -1 : 1;
      const L = (k) => { const c = p.a.c + T.legs.indexOf(k); return new THREE.Vector3(B.hx(c), 1.5, B.hy(p.a.r)); };
      const X = d.st < 0 ? 'C' : 'E';
      (d.st < 0 ? [['B', s * (d.ib || 0)], ['E', s * (d.it || 0)]] : [['B', s * (d.ib || 0)], ['C', s * (d.ic || 0)]]).forEach(([k, i]) => {
        if (!flows(i)) return;
        // bacaktan yukarı, gövdenin içinden (görünmez) öbür bacağa, aşağı
        const a = L(k), b = L(X), zi = a.z - 3;
        let pts = [a, a.clone().setY(7), a.clone().setY(10).setZ(zi), b.clone().setY(10).setZ(zi), b.clone().setY(7), b];
        if (i < 0) pts = pts.reverse();
        add(pts, i, bad.has(p.id), () => 1.6);
      });
    }
    // voltmetre: küçük akım kırmızı probdan multimetrenin içinden siyah proba geçer
    if (vm && st.jacks && st.cable && st.cable.red && st.cable.black) {
      let pts = [...st.cable.red, ...[...st.cable.black].reverse()];
      if (vm < 0) pts = pts.reverse();
      add(pts, vm, false, () => 3.4, 'meter');
    }
    // ampermetre: akım kırmızı probdan multimetrenin içinden siyah proba geçer
    const m = S.meter, mi = res.meter && res.meter.i;
    // ampermetre kısa devresinde (probların kaynağa doğrudan değmesi) yol multimetrenin içinden geçer
    if ((!onlyShort || Math.abs(mi || 0) > 0.2) && m.mode === 'A' && m.red && m.black && st.jacks && Math.abs(mi || 0) > 1e-5) {
      // kırmızı probun ucu → kırmızı kablo boyunca → multimetrenin içinden → siyah kablo boyunca → siyah probun ucu
      const cr = st.cable && st.cable.red, cb = st.cable && st.cable.black;
      if (!cr || !cb) return;
      let pts = [...cr, ...[...cb].reverse()];
      if (mi < 0) pts = pts.reverse();
      add(pts, mi, Math.abs(mi) > 0.2 || bad.has('meter'), () => 3.4);
    }
  }
  const Z = new THREE.Vector3(0, 0, 1), TQ = new THREE.Quaternion(), TS = new THREE.Vector3(), TD = new THREE.Vector3();
  function animateFlow(t) {
    if (!st.flow.length && !flowOk.count && !flowBad.count && !flowTiny.count) return;
    need(); // akış kapanınca da son bir kare: halkalar silinsin
    let a = 0, b = 0, c = 0;
    const M = new THREE.Matrix4(), P = new THREE.Vector3();
    for (const f of st.flow) {
      const ph = ((t * f.spd) / f.len) % 1, N = f.samp.length - 1;
      for (let k = 0; k < f.n; k++) {
        const u = ((k / f.n + ph) % 1) * N, i0 = Math.floor(u), fr = u - i0;
        const i1 = Math.min(N, i0 + 1);
        P.copy(f.samp[i0]).lerp(f.samp[i1], fr);
        // halka akış yönüne dik durur (yolu sarar)
        TD.subVectors(f.samp[Math.min(N, i0 + 2)], f.samp[Math.max(0, i0 - 1)]);
        if (TD.lengthSq() < 1e-6) TD.set(0, 1, 0);
        TQ.setFromUnitVectors(Z, TD.normalize());
        const r = f.rad[i0] + (f.rad[i1] - f.rad[i0]) * fr;
        M.compose(P, TQ, TS.set(r, r, r));
        if (f.hz) { if (b < FLOW_MAX) flowBad.setMatrixAt(b++, M); } else if (f.tiny) { if (c < FLOW_MAX) flowTiny.setMatrixAt(c++, M); } else if (a < FLOW_MAX) flowOk.setMatrixAt(a++, M);
      }
    }
    flowOk.count = a; flowBad.count = b; flowTiny.count = c;
    flowOk.instanceMatrix.needsUpdate = true; flowBad.instanceMatrix.needsUpdate = true; flowTiny.instanceMatrix.needsUpdate = true;
    if (b) { const k = 0.5 + 0.5 * Math.sin(t * 12); flowBad.material.color.setRGB(1, 0.16 + 0.6 * k, 0.1 + 0.5 * k); }
    for (const g of st.flowGlow) g.material.opacity = 0.15 + 0.45 * (0.5 + 0.5 * Math.sin(t * 12));
  }

  // bütün kabloları birlikte çöz, sonra çiz. Kablolar ve parçalar değişmediyse eski çözümü kullan.
  function drawWires() {
    const k = JSON.stringify([st.wires.map((w) => [w.a.x, w.a.z, w.b.x, w.b.z]), st.obs]);
    if (k !== st.wireKey) { st.wireKey = k; st.wirePts = solveWires(st.wires, st.obs); }
    st.wires.forEach((w, i) => {
      const pts = st.wirePts[i];
      const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
      const t = mesh(new THREE.TubeGeometry(curve, Math.min(480, pts.length * 3), WIRE_R, 10, false), mat(w.col, { roughness: 0.45 }));
      t.userData.pid = w.id;
      partsG.add(t);
    });
  }

  function rebuild() {
    shade('parts'); st.hot.clear();
    partsG.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.userData.tex) o.userData.tex.dispose();
      if (o.userData.meter) o.material[2].dispose(); // her yenilemede yeni ekran malzemesi oluşuyor
      else if (o.material && !Array.isArray(o.material) && o.material.map && (o.userData.msg !== undefined || o.userData.scope)) o.material.dispose();
      else if (o.userData.scope && Array.isArray(o.material)) o.material[2].dispose();
      if (o.isSprite && o.material.map === smokeTex) o.material.dispose();
    });
    partsG.clear();
    st.smoke = []; st.spin = []; st.danger = []; st.wires = []; st.obs = [];
    const S = B.S, res = B.ui.res, danger = B.ui.danger || [], sel = B.ui.ss || new Set();
    if (B.cols() !== st.cols) { st.cols = B.cols(); buildBoard(); }
    for (const p of S.parts) {
      const d = (res && res.parts && res.parts[p.id]) || { i: 0, v: 0, p: 0 };
      let at;
      const n0 = partsG.children.length;
      if (p.type === 'ic') at = icPart(p, d);
      else if (p.type === 'seg') at = segPart(p, d);
      else if (p.type === 'sw') at = swPart(p);
      else if (p.type === 'pot') at = potPart(p, d);
      else if (p.type === 'bjt' || p.type === 'fet') at = bjtPart(p, d);
      else if (p.type === 'rly') at = rlyPart(p, d);
      else at = twoLead(p, d);
      for (let i = n0; i < partsG.children.length; i++) partsG.children[i].userData.pid = p.id;
      // kablonun yolu fizikle çizildiği için ortası bir şey anlatmaz: takılı olduğu iki deliği halkaya al
      if (sel.has(p.id)) {
        if (p.type === 'wire') [p.a, p.b].forEach((q) => addSel(P(q.r, q.c, 1.2), 9));
        else if (at) addSel(at.clone().setY(1.2), ['ic', 'seg', 'rly', 'pot', 'bjt', 'fet'].includes(p.type) ? 42 : 20);
      }
      if (danger.includes(p.id) && p.type === 'wire') [p.a, p.b].forEach((q) => addDanger(P(q.r, q.c, 1), 9));
      else if (danger.includes(p.id) && at) addDanger(at.clone().setY(1), ['ic', 'seg', 'rly', 'pot', 'bjt', 'fet'].includes(p.type) ? 40 : 18);
    }
    drawWires();
    for (const k in probeG) probeG[k] = null;
    st.jacks = { ...meterModel(), ...scopeModel() };
    Object.keys(B.PROBES).forEach((k) => probe(k));
    cards();
    buildFlow();
    const fb = host.querySelector('#v3dFlow');
    if (fb) { fb.setAttribute('aria-pressed', B.flow); fb.textContent = B.flow ? tx('Akışı gizle') : tx('Akışı göster'); }
    updatePowerBtn();
  }

  // Görünümün imzası: base değişirse sahne baştan kurulur. Sadece bir parçanın canlı durumu (akım, LED parlaklığı,
  // entegre çıkışları) değiştiyse o parça yerinde yenilenir. 555 gibi kendi kendine salınan devrelerde bu durum
  // saniyede birkaç kez değişir; her seferinde bütün sahneyi kurmak telefonda 3D'yi kilitliyordu.
  // Parçaların iç durumu (p.st: 555 ve flip-flop hafızası, p.vc: kondansatör gerilimi) imzaya girmez, görünen etkisi liveOf'ta.
  function liveOf(p) {
    const res = B.ui.res, d = res && res.parts && res.parts[p.id];
    if (!d) return '0';
    const out = p.type === 'ic' && d.powered ? B.outLevels(p, B.ICS[p.chip]).map((o) => (o.level ? 1 : 0)).join('') : '';
    return JSON.stringify([Math.round((d.i || 0) * 2e4), d.p > B.PMAX ? 1 : 0, d.powered ? 1 : 0, d.on === true ? 1 : 0, p.type === 'rly' ? Math.round((d.ic || 0) * 2e4) : 0, d.seg ? Object.values(d.seg).map((x) => Math.round(x * 2e4)).join() : '', out]);
  }
  function signature() {
    const S = B.S;
    const parts = S.parts.map(({ st: _s, vc: _v, ...p }) => p); // vc: kondansatörün anlık gerilimi, zamanla değişir
    const base = JSON.stringify([B.cols(), parts, S.meter.red, S.meter.black, S.meter.mode, S.scope.ch1, S.scope.ch2, B.ui.danger, S.supply.on, B.flow, !!B.ui.short, (B.ui.msgs || []).map((m) => m.sev + m.title), st.face, [...(B.ui.ss || [])]]);
    return { base, live: S.parts.map(liveOf), dmm: JSON.stringify(B.dmmRead()) };
  }

  // Multimetrede sadece okunan değer değiştiyse yalnız aletin kendisini yenile.
  function refreshMeter() {
    need();
    for (const o of partsG.children.filter((x) => x.userData.meter)) {
      o.geometry.dispose(); o.userData.tex.dispose();
      partsG.remove(o);
    }
    meterModel();
    if (B.flow) buildFlow(); // akış, voltmetrenin okuduğu değere de bağlı
  }

  // Canlı durumu değişen parçaları yerinde yeniden çiz (kablolar akımla değişmez; akış halkaları buildFlow'da).
  function refreshParts(list) {
    need(); // parçaların biçimi ve yeri aynı, gölge değişmez
    const ids = new Set(list.filter((p) => p.type !== 'wire').map((p) => p.id));
    if (ids.size) {
      // kendi kendine değişen parçalar birleştirilmiş çizimin dışında kalır, yoksa her değişimde yeniden birleştirmek gerekir
      if ([...ids].some((id) => !st.hot.has(id))) { ids.forEach((id) => st.hot.add(id)); loose('parts'); }
      const old = partsG.children.filter((o) => ids.has(o.userData.pid));
      for (const o of old) {
        o.traverse((c) => {
          if (c.geometry) c.geometry.dispose();
          if (c.userData.tex) c.userData.tex.dispose();
          // malzemeler bilerek dispose edilmiyor: LED sönünce gölgelendirici silinir, yanınca yeniden derlenir ve takılırdı
        });
        partsG.remove(o);
      }
      const res = B.ui.res, nObs = st.obs.length;
      for (const p of B.S.parts) {
        if (!ids.has(p.id)) continue;
        const d = (res && res.parts && res.parts[p.id]) || { i: 0, v: 0, p: 0 };
        const n0 = partsG.children.length;
        if (p.type === 'ic') icPart(p, d);
        else if (p.type === 'seg') segPart(p, d);
        else if (p.type === 'sw') swPart(p);
        else if (p.type === 'pot') potPart(p, d);
        else if (p.type === 'bjt' || p.type === 'fet') bjtPart(p, d);
        else if (p.type === 'rly') rlyPart(p, d);
        else twoLead(p, d);
        for (let i = n0; i < partsG.children.length; i++) partsG.children[i].userData.pid = p.id;
      }
      st.obs.length = nObs; // engeller aynı; kablo fiziği bu yenilemede tekrar çözülmüyor
      st.smoke = st.smoke.filter((o) => o.parent); st.spin = st.spin.filter((o) => o.parent);
      st.danger = st.danger.filter((o) => o.parent);
    }
    if (B.flow) buildFlow();
  }

  // ---------- hız ----------
  // Birleştirme: aynı malzemeyi kullanan, kıpırdamayan parçalar tek seferde çizilir (yüzlerce çizim yerine birkaç on).
  // Asıl nesneler sahnede kalır (dokunma ve taşıma onlarla çalışır), sadece 1. katmana alınıp çizimden çıkarılır.
  const BAKE = { board: { src: boardG }, parts: { src: partsG }, trays: { src: trayG } };
  for (const k in BAKE) { const b = BAKE[k]; b.out = new THREE.Group(); b.hid = []; b.at = 0; b.ok = false; scene.add(b.out); }
  function loose(k) {
    const b = BAKE[k];
    b.at = performance.now() + 220;
    if (!b.ok) return;
    b.ok = false;
    b.out.children.forEach((o) => o.geometry.dispose());
    b.out.clear();
    b.hid.forEach((o) => { o.layers.set(0); o.matrixAutoUpdate = true; }); b.hid = [];
  }
  function bake(now) {
    if (st.drag) return;
    for (const k in BAKE) {
      const b = BAKE[k];
      if (!b.ok && now > b.at) { b.ok = true; merge(b, k); need(1); return; } // karede en çok bir grup
    }
  }
  function merge(b, k) {
    const sets = new Map();
    b.src.updateMatrixWorld(true);
    b.src.traverse((o) => {
      if (!o.isMesh || !o.visible || o.userData.meter || o.userData.live || st.hot.has(o.userData.pid)) return;
      const ms = Array.isArray(o.material) ? o.material : [o.material], g = o.geometry;
      if (!g.index || ms.some((m) => !m.isMeshStandardMaterial || m.transparent)) return;
      const gr = Array.isArray(o.material) ? g.groups : [{ start: 0, count: g.index.count, materialIndex: 0 }];
      for (const q of gr) {
        const m = ms[q.materialIndex], id = m.uuid + o.castShadow;
        if (!sets.has(id)) sets.set(id, { m, cast: o.castShadow, list: [] });
        sets.get(id).list.push([o, q]);
      }
      b.hid.push(o);
    });
    const N = new THREE.Matrix3();
    for (const { m, cast, list } of sets.values()) {
      // her parçanın kullandığı nokta aralığı [lo, hi) olduğu gibi kopyalanır (hız için düz dizilerle)
      let nv = 0, ni = 0;
      for (const e of list) {
        const I = e[0].geometry.index.array, q = e[1];
        let lo = 1e9, hi = -1;
        for (let i = q.start; i < q.start + q.count; i++) { const a = I[i]; if (a < lo) lo = a; if (a > hi) hi = a; }
        e.push(lo, hi + 1); nv += hi + 1 - lo; ni += q.count;
      }
      const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(ni);
      let w = 0, t = 0;
      for (const [o, q, lo, hi] of list) {
        const A = o.geometry.attributes, P0 = A.position.array, N0 = A.normal.array, U0 = A.uv.array, I = o.geometry.index.array;
        const M = o.matrixWorld.elements, K = N.getNormalMatrix(o.matrixWorld).elements;
        for (let i = q.start; i < q.start + q.count; i++) idx[t++] = I[i] - lo + w;
        for (let a = lo; a < hi; a++, w++) {
          const x = P0[a * 3], y = P0[a * 3 + 1], z = P0[a * 3 + 2], e = N0[a * 3], f = N0[a * 3 + 1], h = N0[a * 3 + 2];
          pos[w * 3] = M[0] * x + M[4] * y + M[8] * z + M[12];
          pos[w * 3 + 1] = M[1] * x + M[5] * y + M[9] * z + M[13];
          pos[w * 3 + 2] = M[2] * x + M[6] * y + M[10] * z + M[14];
          const nx = K[0] * e + K[3] * f + K[6] * h, ny = K[1] * e + K[4] * f + K[7] * h, nz = K[2] * e + K[5] * f + K[8] * h, L = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nor[w * 3] = nx / L; nor[w * 3 + 1] = ny / L; nor[w * 3 + 2] = nz / L;
          uv[w * 2] = U0[a * 2]; uv[w * 2 + 1] = U0[a * 2 + 1];
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(new THREE.BufferAttribute(idx, 1));
      const o = mesh(g, m, cast);
      if (k === 'board') o.renderOrder = 1;
      b.out.add(o);
    }
    b.hid.forEach((o) => { o.layers.set(1); o.matrixAutoUpdate = false; }); // yerleri değişmiyor: her karede yeniden hesaplanmasın
  }

  // Masada gölge düşebilecek kareler: gölge yapan her nesnenin kutusu güneş yönünde masaya izdüşürülür.
  const CELL = 40, FB = new THREE.Box3();
  function floorShadow() {
    const d = sun.target.position.clone().sub(sun.position), Y = table.position.y, E = Math.ceil((B.BW() * 0.75 + 900) / CELL), T = center();
    const on = new Uint8Array(4 * E * E), ci = (x, t) => THREE.MathUtils.clamp(Math.floor((x - t) / CELL) + E, 0, 2 * E - 1);
    scene.updateMatrixWorld();
    [boardG, partsG, trayG].forEach((G) => G.traverse((o) => {
      if (!o.isMesh || !o.castShadow) return;
      const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox();
      FB.copy(g.boundingBox).applyMatrix4(o.matrixWorld);
      const t0 = (Math.max(Y, FB.min.y) - Y) / -d.y, t1 = (Math.max(Y, FB.max.y) - Y) / -d.y, pad = 8;
      const x0 = ci(FB.min.x + Math.min(d.x * t0, d.x * t1) - pad, T.x), x1 = ci(FB.max.x + Math.max(d.x * t0, d.x * t1) + pad, T.x);
      const z0 = ci(FB.min.z + Math.min(d.z * t0, d.z * t1) - pad, T.z), z1 = ci(FB.max.z + Math.max(d.z * t0, d.z * t1) + pad, T.z);
      for (let z = z0; z <= z1; z++) on.fill(1, z * 2 * E + x0, z * 2 * E + x1 + 1);
    }));
    const pos = [], nor = [], idx = [];
    for (let z = 0; z < 2 * E; z++) for (let x = 0; x < 2 * E; x++) {
      if (!on[z * 2 * E + x]) continue;
      let e = x; while (e < 2 * E && on[z * 2 * E + e]) e++;
      const n = pos.length / 3, X0 = T.x + (x - E) * CELL, X1 = T.x + (e - E) * CELL, Z0 = T.z + (z - E) * CELL, Z1 = Z0 + CELL;
      pos.push(X0, Y, Z0, X1, Y, Z0, X0, Y, Z1, X1, Y, Z1); nor.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
      idx.push(n, n + 2, n + 1, n + 2, n + 3, n + 1);
      x = e;
    }
    floorSh.geometry.dispose();
    const g = floorSh.geometry = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
  }

  // Akıllı çözünürlük: hareket sürerken kareler gerçekten yetişmiyorsa (art arda iki ölçümde 40 FPS altı) çözünürlük bir
  // kademe düşer, hareket bitince hemen tam çözünürlükle bir kare çizilir. Düşürmek işe yaramıyorsa (ör. pil tasarrufu
  // ekranı 30 FPS'e sınırlamış) geri alınır ve bir daha denenmez. Uzun süre rahat giderse bir kademe geri yükselir.
  const SCALE = [1, 0.8, 0.65];
  const pc = { lvl: 0, max: SCALE.length - 1, run: 0, idle: 0, last: 0, iv: [], slow: 0, good: 0, ups: 0, was: 0, fps: 0 };
  function setPR(l) { const v = Math.max(Math.min(PR, 1), PR * SCALE[l]); if (Math.abs(renderer.getPixelRatio() - v) > 0.01) { renderer.setPixelRatio(v); return true; } return false; }
  function pace(now, drew) {
    if (!drew) {
      pc.run = 0;
      if (++pc.idle === 8 && setPR(0)) renderer.render(scene, cam);
      if (fpsBox && pc.idle === 8) fpsBox.textContent = fpsText();
      return;
    }
    const dt = now - pc.last;
    pc.last = now; pc.idle = 0; pc.run++;
    if (pc.run === 6) { if (setPR(pc.lvl)) renderer.render(scene, cam); return; }
    if (pc.run < 9 || dt > 400) return;
    pc.iv.push(dt);
    if (pc.iv.length < 30) return;
    const med = pc.iv.sort((a, b) => a - b)[15]; pc.iv = [];
    pc.fps = 1000 / med;
    if (fpsBox) fpsBox.textContent = fpsText();
    const go = (l) => { pc.lvl = l; pc.slow = pc.good = 0; pc.run = 5; }; // bir sonraki karede uygulanır
    if (pc.was) { const w = pc.was; pc.was = 0; if (med > w * 0.92) { pc.max = pc.lvl - 1; go(pc.max); return; } }
    if (med > 25) { pc.good = 0; if (++pc.slow >= 2 && pc.lvl < pc.max) { pc.was = med; go(pc.lvl + 1); } } else {
      pc.slow = 0;
      if (pc.lvl && med < 17.5 && pc.ups < 2 && ++pc.good >= 6) { pc.ups++; go(pc.lvl - 1); }
    }
  }
  // Gizli gösterge: "?" düğmesine 1,5 saniye basılı tutunca açılır/kapanır. FPS · çözünürlük · bir karedeki çizim sayısı
  let fpsBox = null;
  const fpsText = () => `${pc.fps ? Math.round(pc.fps) : '–'} FPS · ${Math.round(SCALE[pc.lvl] * 100)}% · ${renderer.info.render.calls}`;
  {
    const hb = host.querySelector('#v3dHelpB'); let tm = 0, held = false;
    const off = () => clearTimeout(tm);
    hb.addEventListener('pointerdown', () => { held = false; off(); tm = setTimeout(() => {
      held = true;
      if (fpsBox) { fpsBox.remove(); fpsBox = null; return; }
      fpsBox = document.createElement('div'); fpsBox.className = 'v3d-fps'; fpsBox.dir = 'ltr'; fpsBox.textContent = fpsText(); host.appendChild(fpsBox);
    }, 1500); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((k) => hb.addEventListener(k, off));
    hb.addEventListener('contextmenu', (e) => e.preventDefault());
    hb.addEventListener('click', (e) => { if (held) { held = false; e.stopPropagation(); } });
  }

  // ---------- kamera ----------
  // Masadaki her şey görünsün: tepsiler, breadboard, ölçü aletleri ve uyarılar. Üstteki düğmeler (ve seçenek şeridi)
  // ile alttaki düğme çubuğunun kapattığı yerler hariç, kalan alana sığacak şekilde kamera birkaç adımda ayarlanır.
  const fitC = new THREE.PerspectiveCamera();
  function fitCam(dir) {
    const b = layout().box, pts = [];
    for (const u of [b.u0 - 10, b.u1 + 10]) for (const v of [b.v0, b.v1]) for (const y of [MY, MY + 24]) pts.push(L(u, v, y));
    const R = host.getBoundingClientRect(), Hh = R.height || 1;
    const topPx = host.querySelector('.v3d-top').getBoundingClientRect().bottom - R.top + (cam.aspect < 1 ? 100 : 84);
    const botPx = R.bottom - host.querySelector('.v3d-bar').getBoundingClientRect().top + 6;
    const yT = 1 - (2 * topPx) / Hh, yB = -1 + (2 * botPx) / Hh, xL = -0.96, xR = 0.96;
    fitC.fov = cam.fov; fitC.aspect = cam.aspect; fitC.near = cam.near; fitC.far = cam.far; fitC.updateProjectionMatrix();
    const T = new THREE.Vector3(); pts.forEach((p) => T.add(p)); T.divideScalar(pts.length).setY(0);
    let d = 1500;
    const q = new THREE.Vector3(), right = new THREE.Vector3(), upv = new THREE.Vector3();
    for (let it = 0; it < 10; it++) {
      fitC.position.copy(T).addScaledVector(dir, d); fitC.lookAt(T); fitC.updateMatrixWorld();
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const p of pts) { q.copy(p).project(fitC); x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
      const s = Math.max((x1 - x0) / (xR - xL), (y1 - y0) / Math.max(0.2, yT - yB));
      const hh = d * Math.tan(THREE.MathUtils.degToRad(fitC.fov / 2)), hw2 = hh * fitC.aspect;
      right.setFromMatrixColumn(fitC.matrixWorld, 0); upv.setFromMatrixColumn(fitC.matrixWorld, 1);
      T.addScaledVector(right, ((x0 + x1) / 2 - (xL + xR) / 2) * hw2).addScaledVector(upv, ((y0 + y1) / 2 - (yT + yB) / 2) * hh);
      // hedef masa düzleminde kalsın: bakış doğrultusunda kaydır (kamera yerinden oynamaz)
      const k = T.y / dir.y; T.addScaledVector(dir, -k); d += k;
      d = THREE.MathUtils.clamp(d * (0.35 + 0.65 * s), 80, 3900);
    }
    return { T, d };
  }
  function view(kind, animate = true) {
    const face = kind === 'side' ? 1 : 0;
    if (face !== st.face) { st.face = face; st.sig = ''; st.dirty = true; }
    if (st.trayKey !== st.face + '|' + B.cols() + I18N.lang) { st.trayKey = st.face + '|' + B.cols() + I18N.lang; buildTrays(); }
    const dirs = { front: new THREE.Vector3(0, 0.75, 0.66), all: new THREE.Vector3(0, 0.75, 0.66), top: new THREE.Vector3(0, 1, 0.001), side: new THREE.Vector3(0.66, 0.75, 0.001) };
    const dir = dirs[kind].clone().normalize();
    const { T, d } = fitCam(dir);
    const to = T.clone().addScaledVector(dir, d);
    if (!animate) { st.tween = null; cam.position.copy(to); ctl.target.copy(T); ctl.update(); return; }
    st.tween = { t0: performance.now(), fromP: cam.position.clone(), toP: to, fromT: ctl.target.clone(), toT: T };
  }

  // ---------- arayüz ----------
  const powerBtn = document.getElementById('v3dPower');
  const spinBtn = host.querySelector('[data-v3d="spin"]');
  function updatePowerBtn() {
    const on = B.S.supply.on;
    powerBtn.textContent = on ? tx('Gücü kapat') : tx('Gücü aç');
    powerBtn.setAttribute('aria-pressed', on);
  }
  host.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.id === 'v3dClose') { if (history.state && history.state.v3d) history.back(); else hide(); return; }
    if (t.id === 'v3dPower') { B.power(); return; }
    if (t.id === 'v3dUndo') { B.undo(); return; }
    if (t.id === 'v3dRedo') { B.redo(); return; }
    if (t.id === 'v3dHelpB') { const open = helpBox.hidden; helpBox.hidden = !open; msgBox.hidden = true; t.setAttribute('aria-expanded', open); if (open) helpBox.querySelector('button').focus({ preventScroll: true }); return; }
    if (t.hasAttribute('data-close')) { const p = t.closest('.v3d-pop'); if (p) p.hidden = true; if (p === helpBox) helpBtn.setAttribute('aria-expanded', false); return; }
    if (t.id === 'v3dFlow') { B.setFlow(!B.flow); return; }
    if (t.dataset.mode) { setMode(t.dataset.mode); return; }
    const v = t.dataset.v3d;
    if (v === 'spin') { ctl.autoRotate = !ctl.autoRotate; t.setAttribute('aria-pressed', ctl.autoRotate); return; }
    if (v) { ctl.autoRotate = false; spinBtn.setAttribute('aria-pressed', false); view(v); }
  });
  window.addEventListener('popstate', () => { if (st.open) hide(); });
  window.addEventListener('sdm-render', () => { st.dirty = true; scr.dirty = true; need(); });
  // dokunuşlardan sonra yarım saniye boyunca her kare çizilir
  ['pointerdown', 'pointerup', 'pointercancel', 'click', 'keydown'].forEach((k) => host.addEventListener(k, () => need(30), true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) shade(); });
  cv.addEventListener('webglcontextrestored', () => shade());
  // dil değişince yazılar yeniden çizilsin
  document.addEventListener('sdm-lang', () => { st.dirty = true; scr.dirty = true; need(); if (st.open) { syncOpts(); syncUndo(); const fb = host.querySelector('#v3dFlow'); if (fb) fb.textContent = B.flow ? tx('Akışı gizle') : tx('Akışı göster'); } });

  // iki mod: kamera (tek parmak döndürür) ve taşıma (tek parmak parçayı sürükler). İki parmak her iki modda yakınlaştırır/kaydırır.
  const modeBtns = host.querySelectorAll('[data-mode]');
  const ROT_TOUCH = ctl.touches.ONE, ROT_MOUSE = ctl.mouseButtons.LEFT;
  function setMode(m) {
    st.mode = m;
    modeBtns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === m));
    ctl.touches.ONE = m === 'cam' ? ROT_TOUCH : -1;
    ctl.mouseButtons.LEFT = m === 'cam' ? ROT_MOUSE : -1;
    if (m === 'move') { ctl.autoRotate = false; spinBtn.setAttribute('aria-pressed', false); }
    else if (B.ui.tool !== 'select') B.setTool('select');
  }
  setMode('cam');

  // anahtarlara dokununca 0/1 değişsin; taşıma modunda parçayı sürükleyince taşınır
  const ray = new THREE.Raycaster(); ray.layers.enable(1); // 1: birleştirildiği için tek başına çizilmeyen ama dokunulabilen parçalar
  const ndc = new THREE.Vector2();
  const boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let down = null, hold = null, nPtr = 0;
  function rayAt(e) {
    const r = cv.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
  }
  function nearestHole(x, z) {
    const pitch = B.hx(1) - B.hx(0);
    const c = Math.max(0, Math.min(B.cols() - 1, Math.round((x - B.hx(0)) / pitch)));
    let r = 0, best = 1e9;
    for (let i = 0; i < 14; i++) { const dd = Math.abs(B.hy(i) - z); if (dd < best) { best = dd; r = i; } }
    return { r, c };
  }
  function boardPoint(e) { rayAt(e); const v = new THREE.Vector3(); return ray.ray.intersectPlane(boardPlane, v) ? v : null; }

  // hedef deliği gösteren halka: yeşil = bırakılabilir, kırmızı = bırakılamaz
  const ringOk = new THREE.MeshBasicMaterial({ color: '#2ecc71', transparent: true, opacity: 0.9, depthTest: false });
  const ringBad = new THREE.MeshBasicMaterial({ color: '#ff3b1f', transparent: true, opacity: 0.9, depthTest: false });
  const marker = new THREE.Mesh(new THREE.TorusGeometry(8, 1.6, 8, 32), ringOk);
  marker.rotation.x = -Math.PI / 2; marker.renderOrder = 10; marker.visible = false;
  scene.add(marker);
  const pend = new THREE.Mesh(new THREE.TorusGeometry(8, 1.8, 8, 32), new THREE.MeshBasicMaterial({ color: '#ffd34d', transparent: true, opacity: 0.95, depthTest: false }));
  pend.rotation.x = -Math.PI / 2; pend.renderOrder = 10; pend.visible = false;
  scene.add(pend);

  function startDrag() {
    shade('parts');
    const h = hold; hold = null;
    if (!h) return;
    if (h.probe) {
      const q = B.getProbe(h.probe);
      // dokunulduğu anda prob kalkar ve parmağı takip eder
      st.drag = { probe: h.probe, to: q ? { r: q.r, c: q.c } : null, at: q ? null : h.at, valid: true };
      ctl.enabled = false; down = null;
      try { navigator.vibrate && navigator.vibrate(15); } catch (err) {}
      showDrag();
      return;
    }
    const p = B.S.parts.find((q) => q.id === h.pid);
    if (!p) return;
    const objs = partsG.children.filter((o) => o.userData.pid === h.pid && (!h.end || o.userData.end === h.end));
    const grab = h.end ? { ...p[h.end] } : nearestHole(h.at.x, h.at.z);
    st.drag = { pid: h.pid, end: h.end, fixRow: p.type === 'ic' || p.type === 'seg' || p.type === 'rly', grab, to: grab, valid: true, objs, base: objs.map((o) => o.position.clone()) };
    ctl.enabled = false; ctl.autoRotate = false; spinBtn.setAttribute('aria-pressed', false);
    down = null;
    try { navigator.vibrate && navigator.vibrate(15); } catch (err) {}
    showDrag();
  }
  function showDrag() {
    shade('parts');
    const D = st.drag;
    if (D.probe) {
      probe(D.probe, D.to, st.jacks, D.to ? null : D.at);
      marker.material = ringOk; marker.visible = !!D.to;
      if (D.to) marker.position.set(B.hx(D.to.c), 0.6, B.hy(D.to.r));
      return;
    }
    const dx = B.hx(D.to.c) - B.hx(D.grab.c), dz = B.hy(D.to.r) - B.hy(D.grab.r);
    D.objs.forEach((o, i) => o.position.copy(D.base[i]).add(new THREE.Vector3(dx, 5, dz)));
    marker.material = D.valid ? ringOk : ringBad;
    marker.position.set(B.hx(D.to.c), 0.6, B.hy(D.to.r));
    marker.visible = true;
  }
  function endDrag(drop) {
    shade('parts');
    const D = st.drag; st.drag = null;
    marker.visible = false; ctl.enabled = true;
    if (!D) return;
    if (D.probe) {
      const q = B.getProbe(D.probe), same = (q && D.to && q.r === D.to.r && q.c === D.to.c) || (!q && !D.to);
      if (drop && same) { probe(D.probe); B.setTool(D.probe); st.dirty = true; return; }
      if (!drop || same || !B.setProbeAt(D.probe, D.to)) probe(D.probe);
      else if (D.to && (D.probe === 'red' || D.probe === 'black') && B.S.meter.mode === 'off') {
        // multimetre kapalıyken prob takılırsa volt kademesine geç ki ekranda hemen bir şey görünsün
        B.meterMode('V'); B.toast(tx('Multimetre V⎓ kademesine alındı. Değiştirmek için multimetreye dokun.'));
      }
      st.dirty = true;
      return;
    }
    const dr = D.to.r - D.grab.r, dc = D.to.c - D.grab.c;
    if (drop && !dr && !dc) { D.objs.forEach((o, i) => o.position.copy(D.base[i])); B.select(D.pid); st.dirty = true; return; }
    let ok = false;
    if (drop && (dr || dc) && D.valid) ok = D.end ? B.moveEnd(D.pid, D.end, D.to) : B.move(D.pid, dr, dc);
    if (!ok) {
      D.objs.forEach((o, i) => o.position.copy(D.base[i]));
      if (drop && (dr || dc)) B.toast(tx('Buraya bırakılamaz, parça eski yerine döndü'));
    }
    st.dirty = true;
  }

  cv.addEventListener('pointerdown', (e) => {
    nPtr++;
    if (nPtr > 1) { clearTimeout(hold && hold.timer); hold = null; if (st.drag) endDrag(false); return; } // iki parmak: yakınlaştırma
    down = { x: e.clientX, y: e.clientY, t: performance.now() }; ctl.autoRotate = false; spinBtn.setAttribute('aria-pressed', false); st.tween = null;
    if (!helpBox.hidden) { helpBox.hidden = true; helpBtn.setAttribute('aria-expanded', false); }
    msgBox.hidden = true;
    rayAt(e);
    // tepsideki bir tuşa basıldı: tuş hemen aşağı ezilsin, parmak kalkınca araç seçilsin
    const th = ray.intersectObjects(trayG.children, true).find((x) => x.object.userData.tile);
    if (th) {
      const t = st.tiles[th.object.userData.tile];
      down.tile = th.object.userData.tile;
      if (t && t.on) {
        t.down = true; t.until = performance.now() + 160;
        try { navigator.vibrate && navigator.vibrate(10); } catch (err) {}
      }
      return;
    }
    const all = ray.intersectObjects(partsG.children, true);
    if (B.ui.tool !== 'select') return; // parça takılırken dokunuşlar deliğe gider (parmak kalkınca)
    const ph = all.find((x) => x.object.userData.probe);
    if (ph && st.mode === 'move' && (!all[0] || all[0].object.userData.probe || all[0].distance > ph.distance - 6)) {
      hold = { probe: ph.object.userData.probe, at: new THREE.Vector3(ph.point.x, 0, ph.point.z) };
      startDrag();
      return;
    }
    const hit = ray.intersectObjects(partsG.children, false).find((x) => x.object.userData.pid !== undefined);
    if (hit && st.mode === 'move') {
      const p = B.S.parts.find((q) => q.id === hit.object.userData.pid);
      let end = p && p.type === 'wire' ? hit.object.userData.end : undefined;
      // kablonun gövdesine ama uca yakın basıldıysa yine o ucu tut
      if (p && p.type === 'wire' && !end && hit.point.y < 16) {
        const da = Math.hypot(hit.point.x - B.hx(p.a.c), hit.point.z - B.hy(p.a.r));
        const db = Math.hypot(hit.point.x - B.hx(p.b.c), hit.point.z - B.hy(p.b.r));
        if (Math.min(da, db) < 11) end = da < db ? 'a' : 'b';
      }
      hold = { pid: hit.object.userData.pid, end, x: e.clientX, y: e.clientY, at: hit.point.clone() };
      startDrag();
    }
  });
  cv.addEventListener('pointermove', (e) => {
    const D = st.drag;
    if (!D) return;
    const v = boardPoint(e);
    if (!v) return;
    if (D.probe) {
      const onBoard = v.x > 6 && v.x < B.BW() - 6 && v.z > 4 && v.z < 344;
      const h = onBoard ? nearestHole(v.x, v.z) : null;
      if (h && D.to && h.r === D.to.r && h.c === D.to.c) return;
      D.to = h; D.at = h ? null : v.clone(); showDrag();
      return;
    }
    const h = nearestHole(v.x, v.z);
    if (D.fixRow) h.r = D.grab.r;
    if (h.r === D.to.r && h.c === D.to.c) return;
    D.to = h;
    const dr = h.r - D.grab.r, dc = h.c - D.grab.c;
    D.valid = !(dr || dc) || (D.end ? B.canMoveEnd(D.pid, D.end, h) : B.canMove(D.pid, dr, dc));
    showDrag();
  });
  const up = (e, drop) => {
    nPtr = Math.max(0, nPtr - 1);
    for (const k in st.tiles) st.tiles[k].down = false;
    if (hold) { clearTimeout(hold.timer); hold = null; }
    if (st.drag) { endDrag(drop); down = null; return; }
    if (!down || !drop) { down = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t, tk = down.tile;
    down = null;
    if (tk) {
      // aynı tuşa tekrar basmak aracı bırakır (Seç'e döner)
      if (moved > 14) return;
      if (st.mode !== 'move') { B.toast(tx('Parça eklemek için önce sol üstteki ok simgesine basıp Taşı moduna geç')); return; }
      if (tk === 'delsel') B.delSel();
      else if (tk === 'clear') B.clearAll();
      else B.setTool(B.ui.tool === tk ? 'select' : tk);
      return;
    }
    if (moved > 8 || dt > 500) return;
    rayAt(e);
    const all = ray.intersectObjects(partsG.children, true);
    const card = all.find((h) => h.object.userData.msg !== undefined);
    if (card && (!all[0] || all[0] === card || all[0].object.userData.msg !== undefined)) { showMsg(card.object.userData.msg); return; }
    // masadaki ya da takılı bir uca dokununca o uç seçilir, sonra bir deliğe dokununca oraya takılır
    if (all[0] && all[0].object.userData.probe) {
      if (st.mode !== 'move') { B.toast(tx('Ucu takmak için önce Taşı moduna geç (sol üstteki ok simgesi)')); return; }
      const k = all[0].object.userData.probe; B.setTool(B.ui.tool === k ? 'select' : k); return;
    }
    const hit = ray.intersectObjects(partsG.children, false).find((h) => h.object.userData.swId || h.object.userData.meter);
    if (B.ui.tool !== 'select' && !(hit && hit.object.userData.meter)) {
      const v = boardPoint(e);
      if (v && v.x > 6 && v.x < B.BW() - 6 && v.z > 4 && v.z < 344) { const h = nearestHole(v.x, v.z); B.hole(h.r, h.c); }
      return;
    }
    if (st.mode === 'move' && !hit) { if (B.ui.ss && B.ui.ss.size) B.select(null); return; }
    if (hit && hit.object.userData.swId) B.toggle(hit.object.userData.swId);
    else if (hit) {
      const i = MODES.findIndex((x) => x[0] === B.S.meter.mode);
      const next = MODES[(i + 1) % MODES.length];
      B.meterMode(next[0]);
      B.toast(tx`Multimetre: ${tx(next[1])}`);
    }
  };
  cv.addEventListener('pointerup', (e) => up(e, true));
  cv.addEventListener('pointercancel', (e) => up(e, false));
  cv.addEventListener('contextmenu', (e) => e.preventDefault());

  function resize() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    cam.aspect = w / h;
    cam.updateProjectionMatrix();
    need();
  }
  new ResizeObserver(resize).observe(host);

  function loop(now) {
    st.raf = requestAnimationFrame(loop);
    if (st.dirty && !st.drag && now - st.last > 90) {
      st.dirty = false; st.last = now;
      const s = signature(), key = s.base + I18N.lang;
      if (key !== st.sig) { st.sig = key; st.live = s.live; st.dmm = s.dmm; rebuild(); }
      else {
        const ch = B.S.parts.filter((p, i) => s.live[i] !== (st.live && st.live[i]));
        st.live = s.live;
        if (ch.length) refreshParts(ch);
        if (s.dmm !== st.dmm) { st.dmm = s.dmm; refreshMeter(); }
      }
    }
    if (st.tween || st.smoke.length || st.danger.length) need();
    if (st.tween) {
      const tw = st.tween, k = Math.min(1, (now - tw.t0) / 650), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      cam.position.lerpVectors(tw.fromP, tw.toP, e);
      ctl.target.lerpVectors(tw.fromT, tw.toT, e);
      if (k >= 1) st.tween = null;
    }
    const t = now / 1000;
    for (const sp of st.smoke) {
      const ph = (t / 2.4 + sp.userData.ph) % 1;
      sp.position.copy(sp.userData.base).add(new THREE.Vector3(ph * 4, ph * 26, 0));
      const s = 6 + ph * 12; sp.scale.set(s, s, 1);
      sp.material.opacity = 0.7 * (1 - ph);
    }
    // dönen pervane ve öten buzzer'ın halkaları
    for (const o of st.spin) {
      if (o.userData.spin) o.rotation.y = -t * 7 * o.userData.spin % (Math.PI * 2);
      else { const ph = (t * 1.6 + o.userData.wave) % 1, k = 1 + ph * 0.9; o.scale.set(k, k, k); o.position.y = o.userData.y + ph * 9; o.material.opacity = 0.75 * (1 - ph); }
      need();
    }
    for (const r of st.danger) r.material.opacity = 0.3 + 0.6 * (0.5 + 0.5 * Math.sin(t * 7.8));
    animateFlow(t);
    animTiles(now);
    // ilk deliği seçilmiş parça: o delik sarı halkayla işaretli kalır
    const pd = B.ui.pending;
    const pv = !!pd && !st.drag && B.ui.tool !== 'select';
    if (pv || pend.visible) need();
    pend.visible = pv;
    if (pv) { pend.position.set(B.hx(pd.c), 0.7, B.hy(pd.r)); const k = 1 + 0.12 * Math.sin(t * 6); pend.scale.set(k, k, k); }
    // ekrandaki çizgi yalnızca zamanla değişen devrelerde akar; diğerlerinde devre değişince bir kez çizilir
    if (now - scr.t > 140 && (B.S.scope.ch1 || B.S.scope.ch2) && (scr.dirty || B.isDynamic())) { scr.t = now; scr.dirty = false; drawScr(); need(); }
    ctl.update();
    bake(now);
    if (st.frames > 0) { st.frames--; if (st.floor) { st.floor = false; floorShadow(); } renderer.render(scene, cam); pace(now, true); }
    else pace(now, false);
  }

  function show() {
    host.hidden = false;
    document.documentElement.classList.add('v3d-open');
    if (!(history.state && history.state.v3d)) history.pushState({ v3d: 1 }, '');
    st.open = true; st.dirty = true; st.sig = '';
    shade();
    resize();
    if (B.cols() !== st.cols) { st.cols = B.cols(); buildBoard(); }
    // telefonda da bilgisayardaki gibi önden açılır: breadboard yatay, karolar sağda, solda ve üstte
    view('front', false);
    syncOpts(); syncUndo();
    if (!st.raf) st.raf = requestAnimationFrame(loop);
    host.querySelector('#v3dClose').focus({ preventScroll: true });
  }
  function hide() {
    st.open = false;
    helpBox.hidden = true; msgBox.hidden = true; helpBtn.setAttribute('aria-expanded', false);
    host.hidden = true;
    document.documentElement.classList.remove('v3d-open');
    cancelAnimationFrame(st.raf); st.raf = 0;
    const b = document.getElementById('open3d'); if (b) b.focus({ preventScroll: true });
  }
  // otomatik testler için: bir karonun, deliğin, ucun ya da uyarı kartının ekrandaki yeri
  function screenOf(w) {
    let p = null;
    if (w.tile) { const t = st.tiles[w.tile]; if (t) { p = new THREE.Vector3(); t.cap.getWorldPosition(p); } }
    else if (w.hole) p = P(w.hole[0], w.hole[1], 0);
    else if (w.mid) p = P(w.mid[0], w.mid[1], w.mid[4] || 0).add(P(w.mid[2], w.mid[3], w.mid[4] || 0)).multiplyScalar(0.5);
    else if (w.obj) partsG.traverse((o) => { if (!p && o.isMesh && o.userData[w.obj] !== undefined && (w.val === undefined || o.userData[w.obj] === w.val)) { p = new THREE.Vector3(); new THREE.Box3().setFromObject(o).getCenter(p); } });
    if (!p) return null;
    const r = cv.getBoundingClientRect(), q = p.project(cam);
    return { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height };
  }
  return { show, hide, screenOf, view, st };
}
