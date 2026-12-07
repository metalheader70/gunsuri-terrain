/**
 * Paper Terrain — Shared C-infinity Flight-Path Choreographer, Sampler & Global Pacing Store.
 * Used identically by both Explore (all timeline dots) and Video Studio (curated video subset).
 */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clamp01 = x => clamp(x, 0, 1);
const smoothstep = (e0, e1, x) => { const d = e1 - e0; const t = clamp01(Math.abs(d) < 1e-9 ? (x >= e0 ? 1 : 0) : (x - e0) / d); return t * t * (3 - 2 * t); };

const PACING_KEY = 'paperTerrain.pacing';
export const DEFAULT_PACING = { cameraSpeed: 1.0, captionHold: 3.55 };

export function loadGlobalPacing() {
  const out = { ...DEFAULT_PACING };
  try {
    const raw = JSON.parse(localStorage.getItem(PACING_KEY) || '{}');
    if (typeof raw.cameraSpeed === 'number') out.cameraSpeed = clamp(raw.cameraSpeed, 0.5, 4.0);
    if (typeof raw.captionHold === 'number') out.captionHold = clamp(raw.captionHold, 1.5, 6.0);
  } catch {}
  return out;
}

export function saveGlobalPacing(p) {
  const clean = {
    cameraSpeed: clamp(Number(p.cameraSpeed) || 1.0, 0.5, 4.0),
    captionHold: clamp(Number(p.captionHold) || 3.55, 1.5, 6.0),
  };
  try { localStorage.setItem(PACING_KEY, JSON.stringify(clean)); } catch {}
  return clean;
}

/**
 * Lightweight 6-sample terrain sightline check: ensures a caption stop's camera neither clips into
 * a hillside nor gets occluded by a mountain ridge in front of the landmark.
 * Prefers small azimuth turns down open valleys first, then gently raises elevation if inside a bowl.
 */
export function findClearView(xKm, zKm, baseAz, baseElev, dist, elevAtKm, kmToWorld, orbitDelta = 0) {
  if (typeof elevAtKm !== 'function' || !(kmToWorld > 0)) {
    return { az: baseAz, elev: baseElev, ly: 0.24 };
  }
  const yPin = elevAtKm(xKm, zKm) + 0.28;
  const checkRay = (azDeg, elevDeg) => {
    const eR = elevDeg * Math.PI / 180, aR = azDeg * Math.PI / 180, hr = dist * Math.cos(eR);
    const dxKm = (Math.sin(aR) * hr) / kmToWorld;
    const dzKm = (Math.cos(aR) * hr) / kmToWorld;
    const dyW = dist * Math.sin(eR);
    const samples = [0.22, 0.38, 0.54, 0.70, 0.85, 1.0];
    for (const s of samples) {
      const groundY = elevAtKm(xKm + dxKm * s, zKm + dzKm * s);
      const rayY = yPin + dyW * s;
      const margin = s >= 0.99 ? 0.32 : 0.14;
      if (groundY > rayY - margin) return false;
    }
    return true;
  };
  const isClearArc = (azDeg, elevDeg) =>
    checkRay(azDeg, elevDeg) && (orbitDelta === 0 || checkRay(azDeg + orbitDelta, elevDeg));

  const elevSteps = [baseElev, Math.max(baseElev + 8, 34), 44, 54, 64];
  const azOffsets = [0, 35, -35, 70, -70, 110, -110, 150, -150];
  for (const el of elevSteps) {
    for (const off of azOffsets) {
      const candAz = baseAz + off;
      if (isClearArc(candAz, el)) {
        return { az: Number(candAz.toFixed(1)), elev: Number(el.toFixed(1)), ly: Number(yPin.toFixed(3)) };
      }
    }
  }
  return { az: Number(baseAz.toFixed(1)), elev: 64.0, ly: Number(yPin.toFixed(3)) };
}

/**
 * Compute a smooth, zero-cut continuous 3D flightPath + caption windows + map era crossfades
 * for ANY list of chronological events (0..N), universal cameraSpeed (0.5x..4.0x), and captionHold (1.5s..6.0s).
 * Returns { flightPath, events, maps, duration, liveOverlayStart } without mutating inputs unless applyToStory is true.
 */
export function buildFlightPlan(rawEvents, story, opts = {}) {
  const halfKm = story.halfKm || 5.0;
  const elevAtKm = opts.elevAtKm || null;
  const kmToWorld = opts.kmToWorld || ((12.8 * 0.5) / halfKm);
  const camSpd = clamp(Number(opts.cameraSpeed ?? DEFAULT_PACING.cameraSpeed) || 1.0, 0.5, 4.0);
  // Recalibrated baseline: UI 1.0x now corresponds to the previous 1.5x cruise pace (0.5x still slows down gracefully!)
  const effSpd = camSpd * 1.5;
  const capHold = clamp(Number(opts.captionHold ?? DEFAULT_PACING.captionHold) || 3.55, 1.5, 6.0);
  const showPlaces = opts.showPlaces !== false;
  const maps = (story.historicalMaps || []).map(m => ({ ...m }));
  const events = showPlaces ? (rawEvents || []).map(e => ({ ...e })) : [];
  const leg = sec => sec / effSpd;
  const rnd = n => Number(n.toFixed(3));
  const rnd1 = n => Number(n.toFixed(1));
  const rnd2 = n => Number(n.toFixed(2));

  const scenicPairs = [
    [[-0.26, -0.20], [ 0.22, -0.14]],
    [[ 0.24, -0.10], [ 0.10,  0.24]],
    [[ 0.18,  0.22], [-0.22,  0.16]],
    [[-0.24,  0.14], [-0.12, -0.22]],
    [[-0.16, -0.22], [ 0.22,  0.10]],
    [[ 0.22,  0.12], [-0.18, -0.14]],
    [[-0.20,  0.18], [ 0.18, -0.18]],
  ];

  const openPush = 2.4;
  const openLz = rnd(halfKm * 0.08);
  const tOpen1 = rnd2(openPush + leg(2.8)), tOpen2 = rnd2(openPush + leg(5.3));
  const fp = [
    // Continuous slow push-in from frame 0 (wider start -> clear read of slab + Place Card, never frozen!)
    { t: 0.0,      elevDeg: 89.4, azimDeg: 0.0,  dist: 34.0, lxKm: 0.0, ly: 0.0,  lzKm: openLz, fov: 33.5, hold: false },
    { t: openPush, elevDeg: 85.0, azimDeg: 0.0,  dist: 30.2, lxKm: 0.0, ly: 0.0,  lzKm: openLz, fov: 33.4, hold: false },
    { t: tOpen1,   elevDeg: 52.0, azimDeg: 0.0,  dist: 15.6, lxKm: 0.0, ly: 0.06, lzKm: rnd(-halfKm * 0.06), fov: 32.4, hold: false },
    { t: tOpen2,   elevDeg: 48.0, azimDeg: 14.0, dist: 13.8, lxKm: rnd(halfKm * 0.16), ly: 0.07, lzKm: rnd(-halfKm * 0.18), fov: 32.2, hold: false },
  ];

  let t = tOpen2, curAz = 14.0;
  const aerialMids = [];
  const unwrapAz = (from, targetDeg) => rnd1(from + ((((targetDeg - from) % 360) + 540) % 360 - 180));

  if (!events.length) {
    // Pure map tour: stay inside the readable front/sides fan so map typography stays legible
    t += leg(4.2); aerialMids.push(rnd2(t));
    fp.push({ t: rnd2(t), elevDeg: 84.0, azimDeg: 48.0, dist: 17.6, lxKm: rnd(-halfKm * 0.20), ly: 0.0, lzKm: rnd(-halfKm * 0.14), fov: 32.8, hold: false });
    t += leg(4.8); aerialMids.push(rnd2(t));
    fp.push({ t: rnd2(t), elevDeg: 46.0, azimDeg: -52.0, dist: 13.2, lxKm: rnd(halfKm * 0.16), ly: 0.08, lzKm: rnd(halfKm * 0.14), fov: 32.2, hold: false });
    t += leg(4.6); aerialMids.push(rnd2(t));
    fp.push({ t: rnd2(t), elevDeg: 84.0, azimDeg: 74.0, dist: 17.6, lxKm: rnd(halfKm * 0.18), ly: 0.0, lzKm: rnd(-halfKm * 0.12), fov: 32.8, hold: false });
    t += leg(4.2); aerialMids.push(rnd2(t));
    fp.push({ t: rnd2(t), elevDeg: 48.0, azimDeg: -24.0, dist: 13.4, lxKm: 0.0, ly: 0.06, lzKm: 0.0, fov: 32.2, hold: false });
    curAz = -24.0;
  } else {
    const baseCycle = ['high_overhead', 'low_swerve', 'mid_orbit', 'low_swerve', 'high_overhead', 'mid_orbit'];
    const nMidMaps = Math.max(0, maps.length - 2);
    const eraLegs = new Set();
    if (nMidMaps > 0 && events.length > 1) {
      for (let mi = 0; mi < nMidMaps; mi++) {
        const legIdx = Math.max(1, Math.min(events.length - 1, Math.round(((mi + 0.5) * (events.length - 1)) / nMidMaps)));
        eraLegs.add(legIdx);
      }
    }

    // Weighted 360-degree spectrum: ~80% readable front & side fan (-82..+78 deg),
    // with 1-2 dramatic full-reverse hero stops (~168 / -166 deg) that glide smoothly back into the readable fan.
    const azSpectrum = [22, 78, 168, -72, -24, 42, -82, -166, 68, 18, -56, 36];
    let lastPhrase = '';
    for (let idx = 0; idx < events.length; idx++) {
      const ev = events[idx];
      const rawTargetAz = (typeof ev.azim === 'number') ? ev.azim : azSpectrum[idx % azSpectrum.length];
      const targetAz = unwrapAz(curAz, rawTargetAz);
      const azAt = frac => rnd1(curAz + (targetAz - curAz) * frac);

      if (idx === 0) {
        t += leg(3.1); curAz = targetAz;
      } else {
        const prev = events[idx - 1];
        const distKm = Math.hypot((ev.xKm || 0) - (prev.xKm || 0), (ev.zKm || 0) - (prev.zKm || 0));
        const normDist = distKm / Math.max(0.1, halfKm);
        let phrase = baseCycle[(idx - 1) % baseCycle.length];

        if (eraLegs.has(idx) && phrase === 'low_swerve') {
          phrase = (lastPhrase === 'high_overhead') ? 'mid_orbit' : 'high_overhead';
        } else if (normDist < 0.20) {
          phrase = eraLegs.has(idx) ? 'high_overhead' : 'short_glide';
        } else if (normDist > 0.50 && phrase === 'high_overhead' && !eraLegs.has(idx)) {
          phrase = 'low_swerve';
        }
        lastPhrase = phrase;

        const [[ax, azK], [bx, bzK]] = scenicPairs[(idx - 1) % scenicPairs.length];

        if (phrase === 'short_glide') {
          t += leg(2.2); curAz = targetAz;
          aerialMids.push(rnd2(t - leg(1.1)));
        } else if (phrase === 'high_overhead') {
          // Rotate early toward the next readable side so wide map crossfades stay legible
          t += leg(2.4); const tA = rnd2(t);
          fp.push({ t: tA, elevDeg: 86.0, azimDeg: azAt(0.42), dist: 17.6, lxKm: rnd(ax * halfKm * 0.7), ly: 0.0, lzKm: rnd(azK * halfKm * 0.7), fov: 32.8, hold: false });
          t += leg(3.2); const tB = rnd2(t);
          aerialMids.push(rnd2(0.5 * (tA + tB)));
          fp.push({ t: tB, elevDeg: 86.0, azimDeg: azAt(0.76), dist: 17.6, lxKm: rnd(bx * halfKm * 0.7), ly: 0.0, lzKm: rnd(bzK * halfKm * 0.7), fov: 32.8, hold: false });
          t += leg(2.4);
          fp.push({ t: rnd2(t), elevDeg: 48.0, azimDeg: azAt(0.92), dist: 10.2, lxKm: rnd(0.5 * (bx * halfKm * 0.7 + ev.xKm)), ly: 0.12, lzKm: rnd(0.5 * (bzK * halfKm * 0.7 + ev.zKm)), fov: 31.8, hold: false });
          t += leg(2.3); curAz = targetAz;
        } else if (phrase === 'low_swerve') {
          const mx = rnd(0.5 * (prev.xKm + ev.xKm) + ax * halfKm * 0.45);
          const mz = rnd(0.5 * (prev.zKm + ev.zKm) + azK * halfKm * 0.45);
          t += leg(2.5); const tM = rnd2(t);
          aerialMids.push(tM);
          fp.push({ t: tM, elevDeg: 24.0, azimDeg: azAt(0.55), dist: 6.4, lxKm: mx, ly: 0.18, lzKm: mz, fov: 31.4, hold: false });
          t += leg(2.8); curAz = targetAz;
        } else {
          t += leg(2.3); const tA = rnd2(t);
          fp.push({ t: tA, elevDeg: 54.0, azimDeg: azAt(0.35), dist: 14.8, lxKm: rnd(ax * halfKm), ly: 0.06, lzKm: rnd(azK * halfKm), fov: 32.4, hold: false });
          t += leg(3.1); const tB = rnd2(t);
          aerialMids.push(rnd2(0.5 * (tA + tB)));
          fp.push({ t: tB, elevDeg: 50.0, azimDeg: azAt(0.74), dist: 14.2, lxKm: rnd(bx * halfKm), ly: 0.06, lzKm: rnd(bzK * halfKm), fov: 32.2, hold: false });
          t += leg(2.8); curAz = targetAz;
        }
      }

      const arriveT = rnd2(t), departT = rnd2(t + capHold);
      const orbitDelta = (idx % 2 === 0) ? 14.0 : -14.0;
      const baseElev = (typeof ev.elev === 'number') ? ev.elev : 26.0;
      const clear = findClearView(ev.xKm, ev.zKm, curAz, baseElev, 4.9, elevAtKm, kmToWorld, orbitDelta);
      const startAz = clear.az;
      const endAz = rnd1(startAz + orbitDelta);

      fp.push({ t: arriveT, elevDeg: clear.elev,                     azimDeg: startAz, dist: 4.9, lxKm: rnd(ev.xKm), ly: clear.ly, lzKm: rnd(ev.zKm), fov: 31.0, hold: true });
      fp.push({ t: departT, elevDeg: rnd1(Math.max(18, clear.elev - 0.5)), azimDeg: endAz,   dist: 4.8, lxKm: rnd(ev.xKm), ly: clear.ly, lzKm: rnd(ev.zKm), fov: 31.0, hold: true });

      ev.tStart = rnd2(arriveT + 0.08);
      ev.tEnd = rnd2(departT + 0.35);
      ev.panelYawDeg = rnd1((startAz + endAz) * 0.5);
      curAz = endAz; t = departT;
    }
  }

  // Ease cleanly onto the nearest North-up multiple (0 deg / 360 deg) for the modern finale
  const finalAz = Math.round(curAz / 360) * 360;
  const midOutAz = rnd1(curAz + (finalAz - curAz) * 0.52);
  t += leg(2.5); const modernT = rnd2(t - leg(0.5));
  fp.push({ t: rnd2(t), elevDeg: 52.0, azimDeg: midOutAz, dist: 14.6, lxKm: rnd(-halfKm * 0.10), ly: 0.06, lzKm: rnd(halfKm * 0.10), fov: 32.2, hold: false });
  t += leg(2.9);
  fp.push({ t: rnd2(t), elevDeg: 58.0, azimDeg: finalAz, dist: 16.4, lxKm: 0.0, ly: 0.05, lzKm: 0.0, fov: 32.6, hold: false });
  // Gentle decelerating pull-out onto the wide establishing finale, then a calm 2.0s rest (1.0s clean + 1.0s fade-out)
  t += leg(3.2); const closeEaseT = rnd2(t);
  fp.push({ t: closeEaseT, elevDeg: 87.0, azimDeg: finalAz, dist: 29.8, lxKm: 0.0, ly: 0.0, lzKm: openLz, fov: 33.4, hold: false });
  const closeRestT = rnd2(closeEaseT + 2.2);
  fp.push({ t: closeRestT, elevDeg: 89.4, azimDeg: finalAz, dist: 32.0, lxKm: 0.0, ly: 0.0, lzKm: openLz, fov: 33.5, hold: true });
  const totalDur = rnd2(closeRestT + 2.0);
  fp.push({ t: totalDur, elevDeg: 89.4, azimDeg: finalAz, dist: 32.0, lxKm: 0.0, ly: 0.0, lzKm: openLz, fov: 33.5, hold: true });

  const fadeScale = Math.sqrt(effSpd);
  if (maps.length >= 2) {
    maps[0].t = 0.0; maps[0].fadeDur = 0.0;
    maps[maps.length - 1].t = modernT; maps[maps.length - 1].fadeDur = rnd2(1.9 / fadeScale);
    const midMaps = maps.slice(1, -1);
    midMaps.forEach((m, mi) => {
      const cIdx = aerialMids.length ? Math.max(0, Math.min(aerialMids.length - 1, Math.round(((mi + 0.5) * aerialMids.length) / midMaps.length) - 1)) : 0;
      m.t = aerialMids.length ? rnd2(Math.max(leg(3.6), aerialMids[cIdx] - leg(0.8))) : rnd2(((mi + 1) / (midMaps.length + 1)) * modernT);
      m.fadeDur = rnd2(1.7 / fadeScale);
    });
  }

  if (opts.applyToStory) {
    const oldDur = Math.max(1, story.duration || 80);
    const scale = totalDur / oldDur;
    for (const yk of (story.yearKeys || [])) yk[0] = rnd2(yk[0] * scale);
    if (story.yearKeys?.length) story.yearKeys[story.yearKeys.length - 1][0] = totalDur;
    story.duration = totalDur;
    story.liveOverlayStart = modernT;
    story.historicalMaps = maps;
    story.historicalEvents = events;
    story.flightPath = fp;
    story.captionHardCutOut = false;
  }

  return { flightPath: fp, events, maps, duration: totalDur, liveOverlayStart: modernT };
}

function evalHermite(pts, key, t, dampHold = 0.25, monotone = true) {
  const n = pts.length;
  if (t <= pts[0].t) return pts[0][key];
  if (t >= pts[n - 1].t) return pts[n - 1][key];
  let i = 0;
  while (i < n - 2 && t >= pts[i + 1].t) i++;
  const p0 = pts[i], p1 = pts[i + 1];
  const dt = Math.max(1e-6, p1.t - p0.t);
  const tangent = idx => {
    if (idx <= 0 || idx >= n - 1) return 0;
    const a = pts[idx - 1], b = pts[idx], c = pts[idx + 1];
    const d1 = (b[key] - a[key]) / Math.max(1e-6, b.t - a.t);
    const d2 = (c[key] - b[key]) / Math.max(1e-6, c.t - b.t);
    if (monotone && d1 * d2 <= 0) return 0;
    const m = 0.5 * (d1 + d2);
    return b.hold ? m * dampHold : m;
  };
  const m0 = tangent(i), m1 = tangent(i + 1);
  const s = clamp01((t - p0.t) / dt), s2 = s * s, s3 = s2 * s;
  return (2*s3 - 3*s2 + 1)*p0[key] + (s3 - 2*s2 + s)*dt*m0 + (-2*s3 + 3*s2)*p1[key] + (s3 - s2)*dt*m1;
}

export function sampleFlightCam(fp, t, kmToWorld) {
  if (!fp || fp.length < 2) return { elev: 48, azim: 0, dist: 19.5, lx: 0, ly: 0.05, lz: 0, fov: 33.5 };
  const pts = fp.map(w => ({ ...w, lxW: (w.lxKm || 0) * kmToWorld, lzW: (w.lzKm || 0) * kmToWorld, ly: w.ly || 0, fov: w.fov || 32.0, azimDeg: w.azimDeg || 0 }));
  const raw = tt => ({
    elev: Math.min(89.5, evalHermite(pts, 'elevDeg', tt, 0.15, true)),
    azim: evalHermite(pts, 'azimDeg', tt, 0.90, false),
    dist: evalHermite(pts, 'dist', tt, 0.15, true),
    lx:   evalHermite(pts, 'lxW', tt, 0.12, false),
    ly:   evalHermite(pts, 'ly', tt, 0.15, true),
    lz:   evalHermite(pts, 'lzW', tt, 0.12, false),
    fov:  evalHermite(pts, 'fov', tt, 0.25, true),
  });
  const tEnd = pts[pts.length - 1].t;
  const edgeFade = smoothstep(0.0, 1.8, t) * smoothstep(tEnd, tEnd - 1.8, t);
  const span = 0.52 * edgeFade;
  if (span < 0.02) return raw(t);
  const offs = [-1.0, -0.66, -0.33, 0.0, 0.33, 0.66, 1.0];
  const wts  = [0.06,  0.12,  0.19, 0.26, 0.19, 0.12, 0.06];
  const acc = { elev: 0, azim: 0, dist: 0, lx: 0, ly: 0, lz: 0, fov: 0 };
  for (let k = 0; k < offs.length; k++) {
    const s = raw(clamp(t + offs[k] * span, 0, tEnd)), w = wts[k];
    acc.elev += s.elev * w; acc.azim += s.azim * w; acc.dist += s.dist * w;
    acc.lx += s.lx * w; acc.ly += s.ly * w; acc.lz += s.lz * w; acc.fov += s.fov * w;
  }
  return acc;
}
