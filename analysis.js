/**
 * Archaeological Analysis Toolkit for Buyeo Gunsuri-saji 3D Paleotopography Viewer:
 *  1. Dynamic ΔZ & Confidence Cartographic Legend
 *  2. Live Cursor 4-Stage Elevation Probe (EPSG:5186 + A / B-1 / B-2 / Now)
 *  3. Paleo-Water Level Plane Simulator (EL 3.5~10.0 m, clipped to stepped study mask)
 *  4. Real-Time 4-Stage Stratigraphic Cross-Section Slicer (3D cut line + 2D SVG profile)
 *  5. Historical Map Blend Opacity & Observation Confidence Overlay Controls
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const DELTA_LEGENDS = {
  a: {
    title: 'A · 백제 직전 자연면 저습지',
    items: [
      { color: '#588996', label: 'EL < 4.5 m (구하도·깊은 습지)' },
      { color: '#8BB3B7', label: 'EL 4.5 ~ 6.0 m (범람원 저지)' },
      { color: '#C6D4CD', label: 'EL 6.0 ~ 7.5 m (완경사 배후)' },
      { color: '#EAE5DA', label: 'EL > 7.5 m (자연 미고지·구릉)' },
    ],
  },
  b1: {
    title: 'B-1 · 최초 성토 두께 (B1 − A)',
    items: [
      { color: '#F0E6CC', label: '+0.1 ~ +0.3 m (미세 정지)' },
      { color: '#DFB66E', label: '+0.3 ~ +0.8 m (중규모 성토)' },
      { color: '#C87B3A', label: '+0.8 ~ +1.5 m (두꺼운 대지)' },
      { color: '#9E4B26', label: '> +1.5 m (핵심 고성토)' },
    ],
  },
  b2: {
    title: 'B-2 · 추가 성토 두께 (B2 − B1)',
    items: [
      { color: '#EFE1CF', label: '배경: B-1 기성토 구역' },
      { color: '#E39A6C', label: '+0.1 ~ +0.5 m (2차 보강)' },
      { color: '#C65239', label: '+0.5 ~ +1.2 m (집중 확장)' },
      { color: '#852B36', label: '> +1.2 m (대규모 후기 성토)' },
    ],
  },
  now: {
    title: '현재 · 근현대 매립·절토 (현재 − B2)',
    items: [
      { color: '#5E9894', label: '< −0.3 m (근현대 절토·굴착)' },
      { color: '#C6D0DA', label: '+0.3 ~ +1.5 m (얕은 복토)' },
      { color: '#7892B0', label: '+1.5 ~ +3.5 m (도로·택지 성토)' },
      { color: '#394D6B', label: '> +3.5 m (제방·고성토 매립)' },
    ],
  },
};

export function mountAnalysisTools(ctx) {
  const {
    THREE, scene, camera, viewportEl, slabMesh, maskVert, GRID, HALF_KM,
    SLAB_SIZE, KM_TO_WORLD, CENTER_E, CENTER_N, demByStage, elevMToWorldY,
    elevAtKm, getActiveStage, getReliefMix, getCurEra, getIsHistoricalEra,
    xfadeUniforms, confTex, confStats, majorSites, signal,
  } = ctx;

  const analysisBtn = document.getElementById('analysisBtn');
  const analysisPanel = document.getElementById('analysisPanel');
  const deltaLegendEl = document.getElementById('deltaLegend');
  const probeEl = document.getElementById('probeReadout');
  const slicePanelEl = document.getElementById('slicePanel');

  if (!analysisPanel) {
    return { syncTerrain() {}, syncStage() {}, syncEra() {}, setHidden() {}, closePanel() {}, cleanup() {} };
  }

  const state = {
    panelOpen: false,
    waterOn: false,
    waterElevM: 7.5,
    sliceOn: false,
    sliceAxis: 'ew', // 'ew' (constant N / zKm) or 'ns' (constant E / xKm)
    slicePosKm: -0.21, // N ~ 407,890 (right across 군수리사지 · 궁남지 · 화지산!)
    histOpacity: 1.0,
    confOn: false,
    hidden: false,
  };

  const disposables = [];
  const hasAllStages = Boolean(demByStage.a && demByStage.b1 && demByStage.b2 && demByStage.now);

  // Sample exact elevation (in meters) from any stage DEM at (xKm, zKm)
  function sampleStageElevM(stageKey, xKm, zKm) {
    const arr = demByStage[stageKey];
    if (!arr) return null;
    const fi = clamp((xKm / HALF_KM) * 0.5 + 0.5, 0, 1) * (GRID - 1);
    const fj = clamp((zKm / HALF_KM) * 0.5 + 0.5, 0, 1) * (GRID - 1);
    const i0 = Math.floor(fi), j0 = Math.floor(fj);
    const i1 = Math.min(GRID - 1, i0 + 1), j1 = Math.min(GRID - 1, j0 + 1);
    if (maskVert) {
      if (!maskVert[j0 * GRID + i0] && !maskVert[j0 * GRID + i1] && !maskVert[j1 * GRID + i0] && !maskVert[j1 * GRID + i1]) {
        return null;
      }
    }
    const tx = fi - i0, tz = fj - j0;
    const v00 = arr[j0 * GRID + i0], v10 = arr[j0 * GRID + i1];
    const v01 = arr[j1 * GRID + i0], v11 = arr[j1 * GRID + i1];
    const top = v00 + (v10 - v00) * tx;
    const bot = v01 + (v11 - v01) * tx;
    return top + (bot - top) * tz;
  }

  // --- 1. 3D Cutout-Clipped Paleo-Water Plane ---
  const waterGeo = new THREE.PlaneGeometry(SLAB_SIZE, SLAB_SIZE, GRID - 1, GRID - 1);
  waterGeo.rotateX(-Math.PI / 2);
  if (maskVert) {
    const N = GRID - 1;
    const kept = [];
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const tl = j * GRID + i, tr = tl + 1, bl = (j + 1) * GRID + i, br = bl + 1;
        if (maskVert[tl] && maskVert[tr] && maskVert[bl] && maskVert[br]) {
          kept.push(tl, bl, tr, bl, br, tr);
        }
      }
    }
    waterGeo.setIndex(kept);
  }
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x356D82,
    roughness: 0.24,
    metalness: 0.08,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.visible = false;
  waterMesh.renderOrder = 2;
  scene.add(waterMesh);
  disposables.push(waterGeo, waterMat);

  function computeFloodPct(stageKey, waterM) {
    const arr = demByStage[stageKey];
    if (!arr) return 0;
    let valid = 0, wet = 0;
    for (let k = 0; k < arr.length; k += 2) {
      if (maskVert && !maskVert[k]) continue;
      valid++;
      if (arr[k] <= waterM) wet++;
    }
    return valid ? (wet / valid) * 100 : 0;
  }

  function syncWaterPlane() {
    waterMesh.visible = Boolean(state.waterOn && !state.hidden);
    if (!waterMesh.visible) return;
    waterMesh.position.y = elevMToWorldY(state.waterElevM, getReliefMix()) + 0.008;
    const pctEl = analysisPanel.querySelector('#waterFloodPct');
    if (pctEl) {
      const pct = computeFloodPct(getActiveStage(), state.waterElevM);
      pctEl.textContent = `침수 ${pct.toFixed(1)}%`;
    }
  }

  // --- 2. 3D Stratigraphic Slice Line + 2D SVG Cross-Section ---
  const SLICE_SAMPLES = 220;
  const sliceLineGroup = new THREE.Group();
  sliceLineGroup.visible = false;
  scene.add(sliceLineGroup);
  let activeSliceLines = [];

  function clearSliceLines() {
    for (const ln of activeSliceLines) {
      sliceLineGroup.remove(ln);
      ln.geometry.dispose();
      ln.material.dispose();
    }
    activeSliceLines = [];
  }

  function sampleSliceProfile() {
    const pts = [];
    for (let s = 0; s < SLICE_SAMPLES; s++) {
      const u = (s / (SLICE_SAMPLES - 1)) * 2 - 1; // -1 .. +1
      const kmCoord = u * HALF_KM;
      const xKm = state.sliceAxis === 'ew' ? kmCoord : state.slicePosKm;
      const zKm = state.sliceAxis === 'ew' ? state.slicePosKm : -kmCoord; // S->N for NS axis
      const a = sampleStageElevM('a', xKm, zKm);
      if (a === null) {
        pts.push(null);
        continue;
      }
      pts.push({
        u,
        distM: (kmCoord + HALF_KM) * 1000,
        xKm,
        zKm,
        E: CENTER_E + xKm * 1000,
        N: CENTER_N - zKm * 1000,
        a,
        b1: sampleStageElevM('b1', xKm, zKm),
        b2: sampleStageElevM('b2', xKm, zKm),
        now: sampleStageElevM('now', xKm, zKm),
      });
    }
    return pts;
  }

  function syncSlice3DLine(profile) {
    clearSliceLines();
    sliceLineGroup.visible = Boolean(state.sliceOn && !state.hidden);
    if (!sliceLineGroup.visible) return;
    // Break into contiguous valid segments so cut line never bridges across the NE stepped cutout
    let seg = [];
    const flush = () => {
      if (seg.length < 2) { seg = []; return; }
      const verts = new Float32Array(seg.length * 3);
      for (let i = 0; i < seg.length; i++) {
        const p = seg[i];
        verts[i * 3 + 0] = p.xKm * KM_TO_WORLD;
        verts[i * 3 + 1] = elevAtKm(p.xKm, p.zKm) + 0.036;
        verts[i * 3 + 2] = p.zKm * KM_TO_WORLD;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      const mat = new THREE.LineBasicMaterial({ color: 0xF06A3E, transparent: true, opacity: 0.96 });
      const ln = new THREE.Line(geo, mat);
      ln.renderOrder = 5;
      sliceLineGroup.add(ln);
      activeSliceLines.push(ln);
      seg = [];
    };
    for (const p of profile) {
      if (p) seg.push(p);
      else flush();
    }
    flush();
  }

  function renderSliceSVG(profile) {
    if (!slicePanelEl) return;
    if (!state.sliceOn || state.hidden) {
      slicePanelEl.classList.remove('open');
      return;
    }
    slicePanelEl.classList.add('open');

    const valid = profile.filter(Boolean);
    if (valid.length < 2) return;

    let minZ = 1e9, maxZ = -1e9;
    for (const p of valid) {
      for (const v of [p.a, p.b1, p.b2, p.now]) {
        if (v !== null && v < minZ) minZ = v;
        if (v !== null && v > maxZ) maxZ = v;
      }
    }
    if (state.waterOn) {
      minZ = Math.min(minZ, state.waterElevM - 0.5);
      maxZ = Math.max(maxZ, state.waterElevM + 1.0);
    }
    const yMin = Math.floor(Math.max(0, minZ - 1.0));
    const yMax = Math.ceil(Math.max(yMin + 6, maxZ + 1.5));

    const W = 640, H = 152;
    const padL = 38, padR = 14, padT = 16, padB = 22;
    const pw = W - padL - padR, ph = H - padT - padB;
    const xOf = distM => padL + (distM / (HALF_KM * 2000)) * pw;
    const yOf = z => padT + (1 - (z - yMin) / Math.max(1, yMax - yMin)) * ph;

    // Build contiguous SVG paths for each curve and fill band
    const buildCurvePath = key => {
      let d = '', pen = false;
      for (const p of profile) {
        if (!p || p[key] === null) { pen = false; continue; }
        d += `${pen ? 'L' : 'M'}${xOf(p.distM).toFixed(1)},${yOf(p[key]).toFixed(1)}`;
        pen = true;
      }
      return d;
    };

    const buildBandPath = (topKey, botKey) => {
      let out = '';
      let seg = [];
      const emit = () => {
        if (seg.length < 2) { seg = []; return; }
        let d = `M${xOf(seg[0].distM).toFixed(1)},${yOf(seg[0][topKey]).toFixed(1)}`;
        for (let i = 1; i < seg.length; i++) d += `L${xOf(seg[i].distM).toFixed(1)},${yOf(seg[i][topKey]).toFixed(1)}`;
        for (let i = seg.length - 1; i >= 0; i--) d += `L${xOf(seg[i].distM).toFixed(1)},${yOf(seg[i][botKey]).toFixed(1)}`;
        out += d + 'Z ';
        seg = [];
      };
      for (const p of profile) {
        if (p && p[topKey] !== null && p[botKey] !== null) seg.push(p);
        else emit();
      }
      emit();
      return out;
    };

    // Grid lines
    const yStep = (yMax - yMin) > 22 ? 10 : ((yMax - yMin) > 12 ? 5 : 2);
    let gridSvg = '';
    for (let z = Math.ceil(yMin / yStep) * yStep; z <= yMax; z += yStep) {
      const y = yOf(z).toFixed(1);
      gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`;
      gridSvg += `<text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" fill="#8E8981" font-size="9.5" font-family="GSM,monospace">${z}m</text>`;
    }
    for (let dm = 0; dm <= 2100; dm += 500) {
      const x = xOf(dm).toFixed(1);
      gridSvg += `<text x="${x}" y="${H - 5}" text-anchor="middle" fill="#8E8981" font-size="9" font-family="GSM,monospace">${dm}m</text>`;
    }

    // Nearby major sites along this slice (within 130 m)
    const sliceCoordVal = state.sliceAxis === 'ew'
      ? Math.round(CENTER_N - state.slicePosKm * 1000)
      : Math.round(CENTER_E + state.slicePosKm * 1000);
    let siteMarkersSvg = '';
    for (const s of (majorSites || [])) {
      const perpM = state.sliceAxis === 'ew'
        ? Math.abs(s.N - sliceCoordVal)
        : Math.abs(s.E - sliceCoordVal);
      if (perpM <= 135) {
        const alongM = state.sliceAxis === 'ew'
          ? (s.xKm + HALF_KM) * 1000
          : (-s.zKm + HALF_KM) * 1000;
        const sx = xOf(alongM);
        siteMarkersSvg += `<line x1="${sx.toFixed(1)}" y1="${padT}" x2="${sx.toFixed(1)}" y2="${H - padB}" stroke="${s.color}" stroke-width="1" stroke-dasharray="2 2" opacity="0.72"/>`;
        siteMarkersSvg += `<text x="${sx.toFixed(1)}" y="${padT - 4}" text-anchor="middle" fill="#F5F2EC" font-size="9.5" font-family="GS,Malgun Gothic,sans-serif">${s.shortName}</text>`;
      }
    }

    let waterSvg = '';
    if (state.waterOn) {
      const wy = yOf(state.waterElevM).toFixed(1);
      waterSvg = `<line x1="${padL}" y1="${wy}" x2="${W - padR}" y2="${wy}" stroke="#6BB2C8" stroke-width="1.3" stroke-dasharray="4 3"/>
        <text x="${W - padR - 2}" y="${Number(wy) - 4}" text-anchor="end" fill="#8CD0E5" font-size="9" font-family="GSM,monospace">수위 EL ${state.waterElevM.toFixed(1)}m</text>`;
    }

    const active = getActiveStage();
    const axisLbl = state.sliceAxis === 'ew'
      ? `동서 토층 단면 (N ${sliceCoordVal.toLocaleString()} · 서→동)`
      : `남북 토층 단면 (E ${sliceCoordVal.toLocaleString()} · 남→북)`;

    slicePanelEl.innerHTML = `
      <div class="slice-hdr">
        <span class="slice-title">${axisLbl}</span>
        <div class="slice-legend">
          <span class="sl-item ${active === 'a' ? 'act' : ''}"><i style="background:#9EA8A4;"></i>A 자연면</span>
          <span class="sl-item ${active === 'b1' ? 'act' : ''}"><i style="background:#DFB66E;"></i>B-1 최초</span>
          <span class="sl-item ${active === 'b2' ? 'act' : ''}"><i style="background:#D95F3B;"></i>B-2 최후</span>
          <span class="sl-item ${active === 'now' ? 'act' : ''}"><i style="background:#7FA0C4;"></i>현재 LiDAR</span>
        </div>
        <button id="sliceCloseBtn" class="icon-btn slice-close" title="단면 닫기">×</button>
      </div>
      <svg class="slice-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        ${gridSvg}
        <path d="${buildBandPath('now', 'b2')}" fill="rgba(116, 148, 184, 0.24)" stroke="none"/>
        <path d="${buildBandPath('b2', 'b1')}" fill="rgba(217, 95, 59, 0.30)" stroke="none"/>
        <path d="${buildBandPath('b1', 'a')}" fill="rgba(223, 182, 110, 0.34)" stroke="none"/>
        ${waterSvg}
        ${siteMarkersSvg}
        <path d="${buildCurvePath('a')}" fill="none" stroke="#A6B0AC" stroke-width="${active === 'a' ? 2.1 : 1.2}" stroke-dasharray="3 2"/>
        <path d="${buildCurvePath('b1')}" fill="none" stroke="#E6BC72" stroke-width="${active === 'b1' ? 2.2 : 1.3}"/>
        <path d="${buildCurvePath('b2')}" fill="none" stroke="#E26740" stroke-width="${active === 'b2' ? 2.3 : 1.4}"/>
        <path d="${buildCurvePath('now')}" fill="none" stroke="#8EB3DA" stroke-width="${active === 'now' ? 2.2 : 1.3}"/>
      </svg>
    `;
    const cBtn = slicePanelEl.querySelector('#sliceCloseBtn');
    if (cBtn) {
      cBtn.onclick = e => {
        e.stopPropagation();
        state.sliceOn = false;
        const cb = analysisPanel.querySelector('#optSliceOn');
        if (cb) cb.checked = false;
        syncSlice();
      };
    }
  }

  function syncSlice() {
    if (!state.sliceOn || state.hidden) {
      clearSliceLines();
      sliceLineGroup.visible = false;
      slicePanelEl?.classList.remove('open');
      return;
    }
    const profile = sampleSliceProfile();
    syncSlice3DLine(profile);
    renderSliceSVG(profile);
  }

  // --- 3. Dynamic ΔZ & Confidence Cartographic Legend ---
  function syncLegend() {
    if (!deltaLegendEl) return;
    if (state.hidden) {
      deltaLegendEl.classList.remove('open');
      return;
    }
    const showDelta = getCurEra() === 'ΔZ';
    const showConf = state.confOn && Boolean(confTex);
    if (!showDelta && !showConf) {
      deltaLegendEl.classList.remove('open');
      return;
    }
    let html = '';
    if (showDelta) {
      const cfg = DELTA_LEGENDS[getActiveStage()] || DELTA_LEGENDS.b1;
      html += `<div class="leg-sec"><div class="leg-title">${cfg.title}</div>` +
        cfg.items.map(it => `<div class="leg-row"><span class="leg-sw" style="background:${it.color};"></span><span>${it.label}</span></div>`).join('') +
        `</div>`;
    }
    if (showConf) {
      const tiers = confStats?.tiers || [
        { label: '1등급 · 직접 실측 인접', color: '#2C9260', pct: 3.7 },
        { label: '2등급 · 근거리 보간', color: '#C2923E', pct: 26.0 },
        { label: '3등급 · 원거리 외삽', color: '#566270', pct: 70.3 },
      ];
      html += `<div class="leg-sec ${showDelta ? 'leg-div' : ''}"><div class="leg-title">관측 신뢰도 (v10.3)</div>` +
        tiers.map(t => `<div class="leg-row"><span class="leg-sw" style="background:${t.color};"></span><span>${t.label} (${Number(t.pct).toFixed(1)}%)</span></div>`).join('') +
        `</div>`;
    }
    deltaLegendEl.innerHTML = html;
    deltaLegendEl.classList.add('open');
  }

  // --- 4. Shader Uniforms Sync (Historical Opacity + Confidence Overlay) ---
  function syncShaderControls() {
    const isHist = getIsHistoricalEra();
    xfadeUniforms.uHistOpacity.value = isHist ? state.histOpacity : 1.0;
    xfadeUniforms.uConfOpacity.value = (state.confOn && confTex && !state.hidden) ? 0.90 : 0.0;
    const histHint = analysisPanel.querySelector('#histBlendHint');
    if (histHint) {
      histHint.textContent = isHist
        ? `현재 레이어(${getCurEra()})와 고지형 블렌드`
        : '1910~1994 역사지도 선택 시 블렌드 적용';
    }
    const histVal = analysisPanel.querySelector('#histBlendVal');
    if (histVal) histVal.textContent = `${Math.round(state.histOpacity * 100)}%`;
  }

  // --- 5. Live Cursor 4-Stage Elevation Probe (Raycaster on slabMesh) ---
  const raycaster = new THREE.Raycaster();
  const ndcPtr = new THREE.Vector2();
  let lastProbeMs = 0;

  const onPointerMove = e => {
    if (state.hidden || !probeEl || !hasAllStages || e.buttons !== 0) return;
    const now = performance.now();
    if (now - lastProbeMs < 48) return;
    lastProbeMs = now;
    const rect = viewportEl.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
    ndcPtr.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndcPtr.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndcPtr, camera);
    const hits = raycaster.intersectObject(slabMesh, false);
    if (!hits.length) {
      probeEl.classList.remove('show');
      return;
    }
    const pt = hits[0].point;
    const xKm = pt.x / KM_TO_WORLD;
    const zKm = pt.z / KM_TO_WORLD;
    const zA = sampleStageElevM('a', xKm, zKm);
    if (zA === null) {
      probeEl.classList.remove('show');
      return;
    }
    const zB1 = sampleStageElevM('b1', xKm, zKm);
    const zB2 = sampleStageElevM('b2', xKm, zKm);
    const zNow = sampleStageElevM('now', xKm, zKm);
    const E = Math.round(CENTER_E + xKm * 1000);
    const N = Math.round(CENTER_N - zKm * 1000);
    const st = getActiveStage();
    probeEl.innerHTML = `
      <span class="pr-coord">E ${E.toLocaleString()} · N ${N.toLocaleString()}</span>
      <span class="pr-sep">|</span>
      <span class="pr-v ${st === 'a' ? 'act' : ''}">A ${zA.toFixed(2)}</span>
      <span class="pr-v ${st === 'b1' ? 'act' : ''}">B-1 ${zB1.toFixed(2)}</span>
      <span class="pr-v ${st === 'b2' ? 'act' : ''}">B-2 ${zB2.toFixed(2)}</span>
      <span class="pr-v ${st === 'now' ? 'act' : ''}">현재 ${zNow.toFixed(2)}m</span>
    `;
    probeEl.classList.add('show');
  };
  const onPointerLeave = () => { probeEl?.classList.remove('show'); };
  viewportEl.addEventListener('pointermove', onPointerMove, { signal });
  viewportEl.addEventListener('pointerleave', onPointerLeave, { signal });

  // --- 6. Build Analysis Drawer UI ---
  const tiers = confStats?.tiers || [
    { id: 1, pct: 3.7 }, { id: 2, pct: 26.0 }, { id: 3, pct: 70.3 },
  ];
  analysisPanel.innerHTML = `
    <div class="an-hdr">
      <span>고지형 분석 도구</span>
      <button id="anCloseBtn" class="icon-btn" style="width:22px;height:22px;font-size:15px;" title="닫기">×</button>
    </div>

    <div class="an-block">
      <label class="set-row">
        <span>고수위(수면) 평면<span class="set-sub" id="waterFloodPct">EL 7.5 m · 침수 면적 계산</span></span>
        <input id="optWaterOn" type="checkbox" class="sw" />
      </label>
      <div class="an-slider-row">
        <span class="an-val" id="waterVal">EL 7.5 m</span>
        <input id="waterRng" class="pace-rng" type="range" min="3.5" max="10.0" step="0.1" value="7.5" />
      </div>
      <div class="an-presets">
        <button class="an-chip" data-wl="5.5">평수위 5.5m</button>
        <button class="an-chip" data-wl="7.5">홍수위 7.5m</button>
        <button class="an-chip" data-wl="8.5">극한 8.5m</button>
      </div>
    </div>

    <div class="an-block">
      <label class="set-row">
        <span>4단계 토층 단면 슬라이서<span class="set-sub">A · B-1 · B-2 · 현재 지층 프로파일</span></span>
        <input id="optSliceOn" type="checkbox" class="sw" />
      </label>
      <div class="an-axis-row">
        <button class="an-chip active" data-axis="ew">동서 단면 (E-W)</button>
        <button class="an-chip" data-axis="ns">남북 단면 (N-S)</button>
      </div>
      <div class="an-slider-row">
        <span class="an-val" id="slicePosVal">N 407,890</span>
        <input id="slicePosRng" class="pace-rng" type="range" min="-0.92" max="0.92" step="0.02" value="-0.21" />
      </div>
    </div>

    <div class="an-block">
      <div class="an-lbl-row">
        <span>고지도 · 항공영상 투명도</span>
        <span class="an-val" id="histBlendVal">100%</span>
      </div>
      <input id="histBlendRng" class="pace-rng" type="range" min="0" max="100" step="5" value="100" />
      <span class="set-sub" id="histBlendHint">1910~1994 역사지도 선택 시 블렌드 적용</span>
    </div>

    <div class="an-block" style="border-bottom:0;padding-bottom:0;">
      <label class="set-row">
        <span>관측 신뢰도 · 보간 구역<span class="set-sub">1등급 ${Number(tiers[0]?.pct || 3.7).toFixed(1)}% · 2등급 ${Number(tiers[1]?.pct || 26.0).toFixed(1)}% · 3등급 ${Number(tiers[2]?.pct || 70.3).toFixed(1)}%</span></span>
        <input id="optConfOn" type="checkbox" class="sw" />
      </label>
    </div>
  `;

  analysisPanel.onclick = e => e.stopPropagation();

  const syncSlicePosLabel = () => {
    const lbl = analysisPanel.querySelector('#slicePosVal');
    if (!lbl) return;
    if (state.sliceAxis === 'ew') {
      lbl.textContent = `N ${Math.round(CENTER_N - state.slicePosKm * 1000).toLocaleString()}`;
    } else {
      lbl.textContent = `E ${Math.round(CENTER_E + state.slicePosKm * 1000).toLocaleString()}`;
    }
  };
  syncSlicePosLabel();

  const setPanelOpen = flag => {
    state.panelOpen = Boolean(flag);
    analysisPanel.classList.toggle('open', state.panelOpen && !state.hidden);
    if (analysisBtn) analysisBtn.classList.toggle('active', state.panelOpen);
  };

  if (analysisBtn) {
    analysisBtn.onclick = e => {
      e.stopPropagation();
      document.getElementById('settingsPop')?.classList.remove('open');
      document.getElementById('aboutPop')?.classList.remove('open');
      document.getElementById('cityMenu')?.classList.remove('open');
      setPanelOpen(!state.panelOpen);
    };
  }
  analysisPanel.querySelector('#anCloseBtn').onclick = () => setPanelOpen(false);

  // Water events
  const optWaterOn = analysisPanel.querySelector('#optWaterOn');
  const waterRng = analysisPanel.querySelector('#waterRng');
  const waterVal = analysisPanel.querySelector('#waterVal');
  const applyWaterVal = v => {
    state.waterElevM = clamp(Number(v), 3.5, 10.0);
    waterRng.value = state.waterElevM.toFixed(1);
    waterVal.textContent = `EL ${state.waterElevM.toFixed(1)} m`;
    if (!state.waterOn) { state.waterOn = true; optWaterOn.checked = true; }
    syncWaterPlane();
    if (state.sliceOn) syncSlice();
  };
  optWaterOn.onchange = () => {
    state.waterOn = optWaterOn.checked;
    syncWaterPlane();
    if (state.sliceOn) syncSlice();
  };
  waterRng.oninput = () => applyWaterVal(waterRng.value);
  analysisPanel.querySelectorAll('[data-wl]').forEach(btn => {
    btn.onclick = () => applyWaterVal(btn.dataset.wl);
  });

  // Slice events
  const optSliceOn = analysisPanel.querySelector('#optSliceOn');
  const slicePosRng = analysisPanel.querySelector('#slicePosRng');
  optSliceOn.onchange = () => {
    state.sliceOn = optSliceOn.checked;
    syncSlice();
  };
  analysisPanel.querySelectorAll('[data-axis]').forEach(btn => {
    btn.onclick = () => {
      state.sliceAxis = btn.dataset.axis;
      analysisPanel.querySelectorAll('[data-axis]').forEach(b => b.classList.toggle('active', b === btn));
      state.slicePosKm = state.sliceAxis === 'ew' ? -0.21 : -0.11; // pass through Gunsuri-saji on both axes
      slicePosRng.value = state.slicePosKm.toFixed(2);
      syncSlicePosLabel();
      if (!state.sliceOn) { state.sliceOn = true; optSliceOn.checked = true; }
      syncSlice();
    };
  });
  slicePosRng.oninput = () => {
    state.slicePosKm = Number(slicePosRng.value);
    syncSlicePosLabel();
    if (!state.sliceOn) { state.sliceOn = true; optSliceOn.checked = true; }
    syncSlice();
  };

  // Historical blend events
  const histBlendRng = analysisPanel.querySelector('#histBlendRng');
  histBlendRng.oninput = () => {
    state.histOpacity = clamp(Number(histBlendRng.value) / 100, 0, 1);
    syncShaderControls();
  };

  // Confidence overlay events
  const optConfOn = analysisPanel.querySelector('#optConfOn');
  optConfOn.onchange = () => {
    state.confOn = optConfOn.checked;
    syncShaderControls();
    syncLegend();
  };

  syncShaderControls();
  syncLegend();

  return {
    syncTerrain() {
      syncWaterPlane();
      if (state.sliceOn) syncSlice();
    },
    syncStage() {
      syncWaterPlane();
      syncLegend();
      if (state.sliceOn) syncSlice();
    },
    syncEra() {
      syncShaderControls();
      syncLegend();
    },
    setHidden(flag) {
      state.hidden = Boolean(flag);
      if (state.hidden) {
        analysisPanel.classList.remove('open');
        slicePanelEl?.classList.remove('open');
        deltaLegendEl?.classList.remove('open');
        probeEl?.classList.remove('show');
      } else {
        if (state.panelOpen) analysisPanel.classList.add('open');
        syncLegend();
      }
      syncWaterPlane();
      syncSlice();
      syncShaderControls();
    },
    closePanel() {
      setPanelOpen(false);
    },
    isPanelOpen() {
      return state.panelOpen;
    },
    cleanup() {
      clearSliceLines();
      scene.remove(waterMesh);
      scene.remove(sliceLineGroup);
      for (const d of disposables) { try { d.dispose(); } catch {} }
      analysisPanel.classList.remove('open');
      analysisPanel.innerHTML = '';
      if (slicePanelEl) { slicePanelEl.classList.remove('open'); slicePanelEl.innerHTML = ''; }
      if (deltaLegendEl) { deltaLegendEl.classList.remove('open'); deltaLegendEl.innerHTML = ''; }
      if (probeEl) { probeEl.classList.remove('show'); probeEl.innerHTML = ''; }
      if (analysisBtn) analysisBtn.classList.remove('active');
    },
  };
}
