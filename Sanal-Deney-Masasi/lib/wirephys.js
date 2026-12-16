// Sanal Deney Masası: kablo fiziği
// Her kablo deliğe dik girer, yumuşak bir kavisle karşı deliğe iner.
// Sonra basit bir fizik çözümü yapılır: kablolar birbirine ve parçalara değer, iç içe geçmez.
// Sonradan takılan kablo, öncekinin üstünden geçer (gerçek masadaki gibi).
import * as THREE from './three.module.min.js';

export const WIRE_R = 2.3;      // kablo yarıçapı
export const COLLAR_TOP = 6.5;  // uçtaki kılıfın üst noktası, kablo buradan çıkar

// wires: [{ a: Vector3, b: Vector3 }]  (delik konumları, y = 0)
// obstacles: [{ x0, x1, y0, y1, z0, z1 }]  (parçaların kapladığı kutular)
// dönüş: her kablo için nokta dizisi (deliğin içinden başlayıp diğer deliğe kadar)
export function solveWires(wires, obstacles, iters = 40) {
  const R = WIRE_R, D = 2 * R + 0.3, E = R + 0.3;
  const P = [], REST = [], W = [], FREE = [], ranges = [];

  wires.forEach((w, wi) => {
    const a = w.a, b = w.b;
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const k = THREE.MathUtils.clamp(dist * 0.38, 10, 30);
    const y = COLLAR_TOP;
    const bez = new THREE.CubicBezierCurve3(
      new THREE.Vector3(a.x, y, a.z), new THREE.Vector3(a.x, y + k, a.z),
      new THREE.Vector3(b.x, y + k, b.z), new THREE.Vector3(b.x, y, b.z)
    );
    const n = THREE.MathUtils.clamp(Math.ceil(bez.getLength() / 2.8), 10, 240);
    const pts = bez.getSpacedPoints(n);
    const s = P.length;
    pts.forEach((q, i) => {
      P.push(q.clone()); REST.push(q); W.push(wi);
      // uçtaki iki nokta sabit: kablo deliğe hep dik girsin
      FREE.push(i > 1 && i < n - 1 ? 1 : 0);
    });
    ranges.push([s, P.length]);
  });

  const N = P.length;
  if (!N) return [];
  const many = wires.length > 1;
  const CH = [];
  ranges.forEach(([s, e], wi) => { for (let i = s; i < e; i += 8) CH.push({ w: wi, s: i, e: Math.min(e, i + 8) }); });
  const off = new THREE.Vector3(), avg = new THREE.Vector3(), d = new THREE.Vector3();

  for (let it = 0; it < iters; it++) {
    let moved = 0;
    // 1) şekil hafızası + yumuşatma: itilen yer komşularına yayılır, kablo kırılmaz
    for (const [s, e] of ranges) {
      for (let i = s + 1; i < e - 1; i++) {
        if (!FREE[i]) continue;
        off.subVectors(P[i], REST[i]);
        avg.subVectors(P[i - 1], REST[i - 1]).add(d.subVectors(P[i + 1], REST[i + 1])).multiplyScalar(0.5);
        off.lerp(avg, 0.5).multiplyScalar(0.985);
        P[i].copy(REST[i]).add(off);
      }
    }

    // 2) kablo-kablo teması: kabloyu 8 noktalık parçalara böl, sadece kutuları değen parçaları karşılaştır
    if (many) {
      for (let c = 0; c < CH.length; c++) {
        const ch = CH[c];
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
        for (let i = ch.s; i < ch.e; i++) { const q = P[i]; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; if (q.z < z0) z0 = q.z; if (q.z > z1) z1 = q.z; }
        ch.x0 = x0 - D; ch.x1 = x1; ch.y0 = y0 - D; ch.y1 = y1; ch.z0 = z0 - D; ch.z1 = z1;
      }
      for (let c1 = 0; c1 < CH.length; c1++) {
        const A = CH[c1];
        for (let c2 = c1 + 1; c2 < CH.length; c2++) {
          const Bc = CH[c2];
          if (Bc.w === A.w || A.x0 > Bc.x1 || Bc.x0 > A.x1 || A.y0 > Bc.y1 || Bc.y0 > A.y1 || A.z0 > Bc.z1 || Bc.z0 > A.z1) continue;
          for (let i = A.s; i < A.e; i++) for (let j = Bc.s; j < Bc.e; j++) {
            const mi = FREE[i], mj = FREE[j];
            if (!mi && !mj) continue;
            d.subVectors(P[j], P[i]);
            const L2 = d.lengthSq();
            if (L2 >= D * D) continue;
            const L = Math.sqrt(L2);
            if (L < 1e-4) d.set(0, 1, 0); else d.divideScalar(L);
            d.y += 0.35; d.normalize(); // sonraki kablo üste çıkmaya meyilli
            const c = (D - L) / (mi + mj);
            if (c > moved) moved = c;
            P[i].addScaledVector(d, -c * mi);
            P[j].addScaledVector(d, c * mj);
          }
        }
      }
    }

    // 3) masa ve parçalar
    for (let i = 0; i < N; i++) {
      if (!FREE[i]) continue;
      const q = P[i];
      if (q.y < R + 0.1) q.y = R + 0.1;
      for (const o of obstacles) {
        if (q.x < o.x0 - E || q.x > o.x1 + E || q.z < o.z0 - E || q.z > o.z1 + E || q.y > o.y1 + E || q.y < o.y0 - E) continue;
        // en kısa çıkış yolu; üstten aşmak biraz daha tercih edilir
        const up = (o.y1 + E - q.y) * 0.7;
        const l = q.x - (o.x0 - E), r = o.x1 + E - q.x, f = q.z - (o.z0 - E), bk = o.z1 + E - q.z;
        const m = Math.min(up, l, r, f, bk);
        if (m > moved) moved = m;
        if (m === up) q.y = o.y1 + E;
        else if (m === l) q.x = o.x0 - E;
        else if (m === r) q.x = o.x1 + E;
        else if (m === f) q.z = o.z0 - E;
        else q.z = o.z1 + E;
      }
    }
    // her şey yerine oturduysa daha fazla hesaplama (telefonda pil ve hız için)
    if (it > 6 && moved < 0.03) break;
  }

  return ranges.map(([s, e], wi) => {
    const a = wires[wi].a;
    return [new THREE.Vector3(a.x, 1.2, a.z), ...P.slice(s, e)];
  });
}

// Prob kabloları: aynı fizik, ama iki ucu da havada ya da multimetrede sabit.
// cables: [{ pts: Vector3[] (dinlenme şekli), r: yarıçap }]  ilk iki ve son iki nokta sabit
// fixed: devre kablolarının çözülmüş noktaları (prob kabloları bunları itmez, sadece onlardan kaçar)
// Sonraki kablo öncekinin üstünden geçer.
// Hız için: devre kablosu noktaları bir ızgaraya konur (her nokta sadece yanındaki hücrelere bakar),
// prob kabloları 8 noktalık parçalara bölünür, sadece kutuları değen parçalar karşılaştırılır.
export function solveCables(cables, fixed, obstacles, iters = 40) {
  const P = [], REST = [], FREE = [], RAD = [], ranges = [];
  cables.forEach((c, ci) => {
    const s = P.length, n = c.pts.length;
    c.pts.forEach((q, i) => { P.push(q.clone()); REST.push(q); RAD.push(c.r); FREE.push(i > 1 && i < n - 2 ? 1 : 0); });
    ranges.push([s, P.length]);
  });
  const N = P.length;
  if (!N) return [];
  const FR = WIRE_R, off = new THREE.Vector3(), avg = new THREE.Vector3(), d = new THREE.Vector3();
  const maxR = Math.max(...RAD), DF = maxR + FR + 0.4, CS = DF;
  // devre kablosu noktaları için ızgara
  const grid = new Map(), key = (x, y, z) => x * 73856093 ^ y * 19349663 ^ z * 83492791;
  for (const w of fixed || []) {
    const k = key(Math.floor(w.x / CS), Math.floor(w.y / CS), Math.floor(w.z / CS));
    let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(w);
  }
  const CH = [];
  ranges.forEach(([s, e], ci) => { for (let i = s; i < e; i += 8) CH.push({ c: ci, s: i, e: Math.min(e, i + 8) }); });
  const DM = 2 * maxR + 0.4;
  for (let it = 0; it < iters; it++) {
    let moved = 0;
    // 1) şekil hafızası + yumuşatma
    for (const [s, e] of ranges) {
      for (let i = s + 1; i < e - 1; i++) {
        if (!FREE[i]) continue;
        off.subVectors(P[i], REST[i]);
        avg.subVectors(P[i - 1], REST[i - 1]).add(d.subVectors(P[i + 1], REST[i + 1])).multiplyScalar(0.5);
        off.lerp(avg, 0.5).multiplyScalar(0.985);
        P[i].copy(REST[i]).add(off);
      }
    }
    // 2) prob kablosu - prob kablosu (parça kutuları değenler)
    if (ranges.length > 1) {
      for (const ch of CH) {
        let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
        for (let i = ch.s; i < ch.e; i++) { const q = P[i]; if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; if (q.z < z0) z0 = q.z; if (q.z > z1) z1 = q.z; }
        ch.x0 = x0 - DM; ch.x1 = x1; ch.y0 = y0 - DM; ch.y1 = y1; ch.z0 = z0 - DM; ch.z1 = z1;
      }
      for (let c1 = 0; c1 < CH.length; c1++) {
        const A = CH[c1];
        for (let c2 = c1 + 1; c2 < CH.length; c2++) {
          const Bc = CH[c2];
          if (Bc.c === A.c || A.x0 > Bc.x1 || Bc.x0 > A.x1 || A.y0 > Bc.y1 || Bc.y0 > A.y1 || A.z0 > Bc.z1 || Bc.z0 > A.z1) continue;
          for (let i = A.s; i < A.e; i++) for (let j = Bc.s; j < Bc.e; j++) {
            const mi = FREE[i], mj = FREE[j];
            if (!mi && !mj) continue;
            const D = RAD[i] + RAD[j] + 0.4;
            d.subVectors(P[j], P[i]);
            const L2 = d.lengthSq();
            if (L2 >= D * D) continue;
            const L = Math.sqrt(L2);
            if (L < 1e-4) d.set(0, 1, 0); else d.divideScalar(L);
            d.y += 0.35; d.normalize(); // sonraki kablo üste çıkmaya meyilli
            const c = (D - L) / (mi + mj);
            if (c > moved) moved = c;
            P[i].addScaledVector(d, -c * mi);
            P[j].addScaledVector(d, c * mj);
          }
        }
      }
    }
    // 3) devre kabloları, parçalar ve breadboard: prob kablosu kenara ya da üste kaçar
    for (let i = 0; i < N; i++) {
      if (!FREE[i]) continue;
      const q = P[i], D = RAD[i] + FR + 0.4;
      if (grid.size) {
        const gx = Math.floor(q.x / CS), gy = Math.floor(q.y / CS), gz = Math.floor(q.z / CS);
        for (let ax = -1; ax <= 1; ax++) for (let ay = -1; ay <= 1; ay++) for (let az = -1; az <= 1; az++) {
          const cell = grid.get(key(gx + ax, gy + ay, gz + az)); if (!cell) continue;
          for (const w of cell) {
            d.subVectors(q, w);
            const L2 = d.lengthSq();
            if (L2 >= D * D) continue;
            const L = Math.sqrt(L2);
            if (L < 1e-4) d.set(0, 1, 0); else d.divideScalar(L);
            d.y += 0.35; d.normalize();
            q.addScaledVector(d, D - L);
            if (D - L > moved) moved = D - L;
          }
        }
      }
      const E = RAD[i] + 0.3;
      for (const o of obstacles) {
        if (q.x < o.x0 - E || q.x > o.x1 + E || q.z < o.z0 - E || q.z > o.z1 + E || q.y > o.y1 + E || q.y < o.y0 - E) continue;
        const up = (o.y1 + E - q.y) * 0.7;
        const l = q.x - (o.x0 - E), r = o.x1 + E - q.x, f = q.z - (o.z0 - E), bk = o.z1 + E - q.z;
        const m = Math.min(up, l, r, f, bk);
        if (m > moved) moved = m;
        if (m === up) q.y = o.y1 + E;
        else if (m === l) q.x = o.x0 - E;
        else if (m === r) q.x = o.x1 + E;
        else if (m === f) q.z = o.z0 - E;
        else q.z = o.z1 + E;
      }
    }
    if (it > 6 && moved < 0.03) break;
  }
  return ranges.map(([s, e]) => P.slice(s, e));
}
