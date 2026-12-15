/**
 * Archaeological Analysis Toolkit for Buyeo Gunsuri-saji 3D Paleotopography Viewer:
 *  1. Dynamic ΔZ & Confidence Cartographic Legend
 *  2. Live Cursor 4-Stage Elevation Probe (EPSG:5186 + A / B-1 / B-2 / Now)
 *  3. Paleo-Water Level Uncertainty (EL 3.5~10.0 m, clipped to stepped study mask)
 *  4. Real-Time 4-Stage Stratigraphic Cross-Section Slicer (3D cut line + 2D SVG profile)
 *  5. Historical Map Blend Opacity & Observation Confidence Overlay Controls
 */

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

const deltaKey = (title, colors, ranges) => ({
  title, items: colors.split(' ').map((color,i) => ({ color:'#'+color, label:ranges[i]+' m' })),
});
const DELTA_LEGENDS = {
  a: deltaKey('A · 저지 표고', '5C8993 8BB0B3 C8D8D2 EFECE4', ['≤2','3.6','5.2','≥6.5']),
  b1: deltaKey('B1 − A · 국소 상대 성토 경향', 'EDE1C4 E2BC79 D68E4E C16036 993B24 6B1F16', ['0.15~0.30','0.30~0.50','0.50~0.80','0.80~1.20','1.20~2.00','≥2.00']),
  b2: deltaKey('B2 − B1 · 국소 상대 성토 경향', 'E8C0AE DA8465 C44D34 9E2A2B 731D34 461128', ['0.15~0.30','0.30~0.60','0.60~1.00','1.00~1.80','1.80~3.00','≥3.00']),
  now: deltaKey('현재 − B2 · 근현대 표고차', '3E7A84 DCE1E8 B3C0D4 8195B8 576B96 3E4A75 272B4D', ['≤−0.25','0.5~1','1~2','2~3','3~4.5','4.5~6.5','≥6.5']),
};

export function mountAnalysisTools(ctx) {
  const {
    THREE, scene, camera, canvas, viewportEl, slabMesh, maskVert, GRID, HALF_KM,
    KM_TO_WORLD, CENTER_E, CENTER_N, demByStage,
    elevAtKm, getActiveStage, getCurEra, getIsHistoricalEra,
    xfadeUniforms, ensureOverlayTex, confStats, diagStats, v4Stats, validLand, majorSites, signal,
    getDisplay, getD9, setD9, getScale, setScale, d9, d9Data,
  } = ctx;

  const analysisBtn = document.getElementById('analysisBtn');
  const analysisPanel = document.getElementById('analysisPanel');
  const deltaLegendEl = document.getElementById('deltaLegend');
  const probeEl = document.getElementById('probeReadout');
  const slicePanelEl = document.getElementById('slicePanel');

  if (!analysisPanel) {
    return { syncTerrain() {}, syncStage() {}, syncEra() {}, setHidden() {}, closePanel() {}, isPanelOpen() { return false; }, hideProbe() {}, cleanup() {} };
  }

  const state = {
    panelOpen: false,
    waterOn: false,
    waterElevM: 7.5,
    sliceOn: false,
    sliceAxis: 'ew', // 'ew' (constant N / zKm) or 'ns' (constant E / xKm)
    slicePosKm: -0.20, // N ~ 407,880 (aligned to step=0.02, right across 군수리사지 · 궁남지 · 화지산)
    histOpacity: 1.0,
    confOn: false, diagOn: false, v4On: false,
    hidden: false,
  };

  const hasAllStages = Boolean(demByStage.a && demByStage.b1 && demByStage.b2 && demByStage.now);

  // Probe, profile and flood always sample the four 11.0 reference grids.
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
    if (!validLand[(Math.round(fj)*GRID + Math.round(fi))*4]) return null;
    const tx = fi - i0, tz = fj - j0;
    const v00 = arr[j0 * GRID + i0], v10 = arr[j0 * GRID + i1];
    const v01 = arr[j1 * GRID + i0], v11 = arr[j1 * GRID + i1];
    const top = v00 + (v10 - v00) * tx;
    const bot = v01 + (v11 - v01) * tx;
    return top + (bot - top) * tz;
  }

  // Stage-specific 1-sigma values:
  // A/B-1/B-2 = 11.0 group-RMS from 핵심비교.csv (55/16/13 groups);
  // now = 0.42 m measured GCP affine residual RMSE (n=321, ground_vertical_corrected_gcp_affine.las.gcp_affine.json).
  const STAGE_SIGMA = { a: 1.18, b1: 1.97, b2: 1.51, now: 0.42 };
  const STAGE_LABEL = { a: 'A', b1: 'B-1', b2: 'B-2', now: '현재' };
  const bands = [
    ['1σ 아래 (침수 우세)', s => `z < H − ${s}`, '#185786'],
    ['±1σ 전이대', s => `|z − H| ≤ ${s}`, '#e6a13f'],
    ['1σ 위 (건조 우세)', s => `z > H + ${s}`, '#9db58a'],
  ];
  const rgba = bands.map(([, ,color]) => [...color.slice(1).match(/../g).map(v => parseInt(v,16)), 200]);
  const floodReadout = () => analysisPanel.querySelector('#waterFloodPct');
  let lastWater = '';
  function syncWaterPlane() {
    const show = state.waterOn && !state.hidden;
    xfadeUniforms.uFloodOn.value = show;
    if (!show) {
      if (!lastWater) return;
      floodReadout().textContent = '';
      lastWater = '';
      syncLegend();
      return;
    }
    const stage = getActiveStage(), h = state.waterElevM;
    const sigma = STAGE_SIGMA[stage] ?? confStats.sigma_m;
    const key = stage + '/' + h + '/' + sigma;
    if (lastWater === key) return;
    lastWater = key;
    const arr = demByStage[stage], counts = [0,0,0];
    const tex = xfadeUniforms.uFloodTex.value;
    for (let k = 0; k < arr.length; k++) {
      const z = arr[k];
      if (!validLand[k*4] || (maskVert && !maskVert[k]) || !Number.isFinite(z)) {
        const ix = k % GRID, iy = (k - ix) / GRID;
        const hatch = ((ix + iy) % 6) < 2;
        tex.image.data.set(hatch ? [88,108,124,218] : [164,180,192,135], k*4);
        continue;
      }
      const band = z < h-sigma ? 0 : z > h+sigma ? 2 : 1;
      counts[band]++;
      tex.image.data.set(rgba[band],k*4);
    }
    tex.needsUpdate = true;
    const total = counts.reduce((a,b) => a+b);
    const pct = counts.map(n => n*100/total);
    const sStr = sigma.toFixed(2);
    const el = floodReadout();
    el.dataset.stats = JSON.stringify({ stage, h, sigma, total, counts, pct, basis:'11.0' });
    el.innerHTML = bands.map(([name, ruleFn, color],i) =>
      `<div class="leg-row"><i class="leg-sw" style="background:${color}"></i>${name} · ${ruleFn(sStr).replace('<','&lt;')}<b>${pct[i].toFixed(2)}%</b></div>`
    ).join('');
    syncLegend();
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
    const sliceCoordVal = state.sliceAxis === 'ew'
      ? Math.round(CENTER_N - state.slicePosKm * 1000)
      : Math.round(CENTER_E + state.slicePosKm * 1000);
    const axisLbl = state.sliceAxis === 'ew'
      ? `동서 토층 단면 (N ${sliceCoordVal.toLocaleString()} · 서→동)`
      : `남북 토층 단면 (E ${sliceCoordVal.toLocaleString()} · 남→북)`;
    if (valid.length < 2) {
      slicePanelEl.innerHTML = `
        <div class="slice-hdr">
          <span class="slice-title">${esc(axisLbl)}</span>
          <button id="sliceCloseBtn" class="icon-btn slice-close" title="단면 닫기">×</button>
        </div>
        <div class="an-note" style="padding:18px 8px;text-align:center;">이 단면선에는 유효 육상 표본이 없습니다. 슬라이더를 이동하세요.</div>
      `;
      const cBtn = slicePanelEl.querySelector('#sliceCloseBtn');
      if (cBtn) cBtn.onclick = e => { e.stopPropagation(); state.sliceOn = false; const cb = analysisPanel.querySelector('#optSliceOn'); if (cb) cb.checked = false; syncSlice(); };
      return;
    }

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
    const spanM = Math.round(HALF_KM * 2000);
    for (let dm = 0; dm <= spanM; dm += 500) {
      const x = xOf(dm).toFixed(1);
      gridSvg += `<text x="${x}" y="${H - 5}" text-anchor="middle" fill="#8E8981" font-size="9" font-family="GSM,monospace">${dm}m</text>`;
    }

    // Nearby major sites along this slice (within 135 m)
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
        siteMarkersSvg += `<line x1="${sx.toFixed(1)}" y1="${padT}" x2="${sx.toFixed(1)}" y2="${H - padB}" stroke="${esc(s.color)}" stroke-width="1" stroke-dasharray="2 2" opacity="0.72"/>`;
        siteMarkersSvg += `<text x="${sx.toFixed(1)}" y="${padT - 4}" text-anchor="middle" fill="#F5F2EC" font-size="9.5" font-family="GS,Malgun Gothic,sans-serif">${esc(s.shortName)}</text>`;
      }
    }

    let waterSvg = '';
    if (state.waterOn) {
      const stageSigma = STAGE_SIGMA[getActiveStage()] ?? confStats.sigma_m;
      const wy = yOf(state.waterElevM).toFixed(1);
      const yTop = yOf(state.waterElevM + stageSigma);
      const yBot = yOf(state.waterElevM - stageSigma);
      const lblY = clamp(Number(wy) - 4, padT + 10, H - padB - 4);
      waterSvg = `<g clip-path="url(#slicePlotClip)"><rect x="${padL}" y="${yTop.toFixed(1)}" width="${pw}" height="${Math.max(0, yBot - yTop).toFixed(1)}" fill="#e6a13f" opacity=".22"/><line x1="${padL}" y1="${wy}" x2="${W - padR}" y2="${wy}" stroke="#6BB2C8" stroke-width="1.3" stroke-dasharray="4 3"/></g>
        <text x="${W - padR - 2}" y="${lblY.toFixed(1)}" text-anchor="end" fill="#8CD0E5" stroke="rgba(18,16,14,0.88)" stroke-width="3" stroke-linejoin="round" paint-order="stroke" font-size="9" font-family="GSM,monospace">수위 EL ${state.waterElevM.toFixed(1)}m (±${stageSigma.toFixed(2)}m)</text>`;
    }

    const active = getActiveStage();

    slicePanelEl.innerHTML = `
      <div class="slice-hdr">
        <span class="slice-title">${esc(axisLbl)}</span>
        <div class="slice-legend">
          <span class="sl-item ${active === 'a' ? 'act' : ''}"><i style="background:#9EA8A4;"></i>A 자연면</span>
          <span class="sl-item ${active === 'b1' ? 'act' : ''}"><i style="background:#DFB66E;"></i>B-1 최초</span>
          <span class="sl-item ${active === 'b2' ? 'act' : ''}"><i style="background:#D95F3B;"></i>B-2 정본</span>
          <span class="sl-item ${active === 'now' ? 'act' : ''}"><i style="background:#7FA0C4;"></i>현재 LiDAR</span>
        </div>
        <button id="sliceCloseBtn" class="icon-btn slice-close" title="단면 닫기">×</button>
      </div>
      <svg class="slice-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs><clipPath id="slicePlotClip"><rect x="${padL}" y="${padT}" width="${pw}" height="${ph}"/></clipPath></defs>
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
    let html = getD9() ? d9.legend() : '';
    const section = (title,items,note='') => {
      html += `<div class="leg-sec"><div class="leg-title">${esc(title)}</div>` +
        items.map(({color,label}) => `<div class="leg-row"><i class="leg-sw" style="background:${esc(color)}"></i>${esc(label)}</div>`).join('') +
        (note ? `<div class="an-note">${esc(note)}</div>` : '') + '</div>';
    };
    if (state.waterOn) {
      const st = getActiveStage();
      const sVal = (STAGE_SIGMA[st] ?? confStats.sigma_m).toFixed(2);
      const stLbl = STAGE_LABEL[st] || st;
      section(`EL ${state.waterElevM.toFixed(1)} m · ±1σ (${stLbl} ${sVal} m)`,
        [
          ...bands.map(([name,,color])=>({color,label:name})),
          {color:'repeating-linear-gradient(135deg,#586c7c 0 2px,#a4b4c0 2px 5px)',label:'③ 하상 등 계산 제외 (빗금)'},
        ],
        '11.0 정본 기준 · 저지 배수 방향 결정 불가');
    }
    if (state.v4On) section('백제 유구선 (v4)',[{color:'#592017',label:`기본 표시 ${v4Stats.visible.toLocaleString()}선`}]);
    if (state.diagOn) section('11.0 진단·위험 마스크',diagStats.legend);
    if (state.confOn) section('11.0 통합 근거·신뢰도', confStats.tiers.map(t => ({
      color:t.color,label:`${t.id} · ${t.label} (${t.pct.toFixed(1)}%)`
    })), '11·12등급 · 대리 A 격리 공백');
    if (getCurEra() === 'ΔZ') {
      const st = getActiveStage();
      const {title,items} = DELTA_LEGENDS[st];
      const deltaNote = st === 'b1' ? 'T_fill 절대 체적 해석 금지'
        : st === 'b2' ? (getDisplay()==='b2_raw' ? '연속면 검토용 · T_fill 절대 체적 해석 금지' : 'T_fill 절대 체적 해석 금지')
        : '';
      section(getDisplay()==='b2_raw' ? 'B-2 연속면 − B-1 · 검토용' : title, items, deltaNote);
    }
    deltaLegendEl.innerHTML = html;
    deltaLegendEl.classList.toggle('open',Boolean(html));
  }

  // --- 4. Shader Uniforms Sync (Historical Opacity + Confidence Overlay) ---
  function syncShaderControls() {
    const isHist = getIsHistoricalEra();
    xfadeUniforms.uHistOpacity.value = (isHist && !state.hidden) ? state.histOpacity : 1.0;
    const confActive = state.confOn && !state.hidden;
    const diagActive = state.diagOn && !state.hidden;
    const v4Active = state.v4On && !state.hidden;
    if (confActive) ensureOverlayTex?.('conf');
    if (diagActive) ensureOverlayTex?.('diag');
    if (v4Active) ensureOverlayTex?.('v4');
    xfadeUniforms.uConfOpacity.value = confActive ? 0.90 : 0.0;
    xfadeUniforms.uDiagOn.value = diagActive;
    xfadeUniforms.uV4On.value = v4Active;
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
    if (canvas && e.target !== canvas) {
      probeEl.classList.remove('show');
      return;
    }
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
      probeEl.textContent = '③ 하상 또는 경계 밖 · 표고 판독 제외';
      probeEl.classList.add('show');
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
      <span class="pr-v ${st === 'a' ? 'act' : ''}" data-stage="a">A ${zA.toFixed(2)}</span>
      <span class="pr-v ${st === 'b1' ? 'act' : ''}" data-stage="b1">B-1 ${zB1.toFixed(2)}</span>
      <span class="pr-v ${st === 'b2' ? 'act' : ''}" data-stage="b2">B-2 정본 ${zB2.toFixed(2)}</span>
      <span class="pr-v ${st === 'now' ? 'act' : ''}" data-stage="now">현재 ${zNow.toFixed(2)}m</span>
      <span class="probe-basis">11.0 정본 기준</span>
    `;
    probeEl.classList.add('show');
  };
  function syncProbeStage() {
    if (!probeEl) return;
    const st = getActiveStage();
    probeEl.querySelectorAll('.pr-v[data-stage]').forEach(el => {
      el.classList.toggle('act', el.dataset.stage === st);
    });
  }
  const onPointerLeave = () => { probeEl?.classList.remove('show'); };
  viewportEl.addEventListener('pointermove', onPointerMove, { signal });
  viewportEl.addEventListener('pointerleave', onPointerLeave, { signal });

  // --- 6. Build Analysis Drawer UI ---
  analysisPanel.innerHTML = `
    <div class="an-hdr">
      <span>재구축 11.0 · 분석</span>
      <button id="anCloseBtn" class="icon-btn" style="width:22px;height:22px;font-size:15px;" title="닫기">×</button>
    </div>

    <div class="an-block" id="phaseAOptions">
      <div class="an-lbl-row">
        <span>수직 배율</span>
        <div class="scale-seg" role="group" aria-label="수직 배율">
          <button class="an-chip" id="scaleEmphasis">강조</button>
          <button class="an-chip" id="scaleReal">1:1 실척</button>
        </div>
      </div>
      <label class="set-row">
        <span>D9 하한 지지 표지 (28곳)<span class="set-sub">B-2 하한의 위치와 영향 범위</span></span>
        <input id="optD9On" type="checkbox" class="sw" />
      </label>
      <select id="d9Jump" aria-label="D9 상세와 위치 확대">
        <option value="">표지 선택 및 위치 확대</option>
        ${d9Data.items.map(i => `<option value="${esc(i.cyl_id)}">${esc(i.cyl_id)} · ${esc(i.rid)} · ${esc(i.cause_type)} ${esc(i.cause_name)}</option>`).join('')}
      </select>
      <div class="set-sub" id="supportNote">하한 2,202칸을 0.30 m 허용차로 비교했습니다. 정본은 지면 상한과 절단 보정도 적용합니다. 1 m 격자에서 정본이 더 낮은 곳은 절단부 37화소입니다.</div>
    </div>

    <div class="an-block">
      <label class="set-row">
        <span>고수위 · ±1σ<span class="set-sub">11.0 정본 (A 1.18 · B-1 1.97 · B-2 1.51 · 현재 0.42 m) · ③ 하상 제외</span></span>
        <input id="optWaterOn" type="checkbox" class="sw" />
      </label>
      <div class="an-slider-row">
        <span class="an-val" id="waterVal">EL 7.5 m</span>
        <input id="waterRng" class="pace-rng" type="range" min="3.5" max="10.0" step="0.1" value="7.5" />
      </div>
      <div id="waterFloodPct" aria-live="polite"></div>
      <div class="an-presets">
        <button class="an-chip" data-wl="5.5">5.5 m</button>
        <button class="an-chip" data-wl="7.5">7.5 m</button>
        <button class="an-chip" data-wl="8.5">8.5 m</button>
      </div>
      <div class="an-note" id="waterSigmaNote">A 자연면 저지 고개 차(0.06~0.48 m) &lt; 수직 오차(1σ 1.18 m). 수문·배수 방향 결정 불가. 침수 면적은 ±1σ 범위로만 해석하세요.</div>
    </div>

    <div class="an-block">
      <label class="set-row">
        <span>4단계 토층 단면 슬라이서<span class="set-sub">A · B-1 · B-2 · 현재 · 11.0 정본 기준</span></span>
        <input id="optSliceOn" type="checkbox" class="sw" />
      </label>
      <div class="an-axis-row">
        <button class="an-chip active" data-axis="ew">동서 단면 (E-W)</button>
        <button class="an-chip" data-axis="ns">남북 단면 (N-S)</button>
      </div>
      <div class="an-slider-row">
        <span class="an-val" id="slicePosVal">N 407,880</span>
        <input id="slicePosRng" class="pace-rng" type="range" min="-0.92" max="0.92" step="0.02" value="-0.20" />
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
        <span>백제 유구선 (v4)</span><input id="optV4On" type="checkbox" class="sw" />
      </label>
      <label class="set-row">
        <span>11.0 통합 근거·신뢰도 (1~12등급)</span>
        <input id="optConfOn" type="checkbox" class="sw" />
      </label>
      <label class="set-row">
        <span>11.0 진단·위험 마스크<span class="set-sub">D9 원통 28개 · D6 단차 137쌍 · R108/R123</span></span>
        <input id="optDiagOn" type="checkbox" class="sw" />
      </label>
      <div class="an-note">T_fill 절대 체적 해석 금지. 발굴지 주변의 국소 상대 성토 경향만 참고하세요. D9 원통 28개는 계산상 돌기입니다. ③ 하상은 미복원 임시값입니다.</div>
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
    if (state.panelOpen && innerWidth < 1001) d9.close();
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

  const supportToggle = analysisPanel.querySelector('#optD9On');
  const jump = analysisPanel.querySelector('#d9Jump');
  const scaleButtons = [analysisPanel.querySelector('#scaleEmphasis'),analysisPanel.querySelector('#scaleReal')];
  function syncWaterSigmaNote() {
    const noteEl = analysisPanel.querySelector('#waterSigmaNote');
    if (!noteEl) return;
    const st = getActiveStage();
    const sVal = (STAGE_SIGMA[st] ?? confStats.sigma_m).toFixed(2);
    const stLbl = STAGE_LABEL[st] || st;
    noteEl.textContent = st === 'now'
      ? `현재 LiDAR 수직 오차(1σ ${sVal} m, GCP 321점 RMSE). 침수 면적은 ±1σ 범위로만 해석하세요.`
      : `A 자연면 저지 고개 차(0.06~0.48 m) < ${stLbl} 수직 오차(1σ ${sVal} m). 수문·배수 방향 결정 불가. 침수 면적은 ±1σ 범위로만 해석하세요.`;
  }
  function syncViewOptions() {
    supportToggle.checked = getD9();
    jump.hidden = !getD9();
    analysisPanel.querySelector('#supportNote').hidden = getActiveStage()!=='b2';
    syncWaterSigmaNote();
    scaleButtons.forEach((btn,i) => {
      const active = Boolean(i) === getScale();
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }
  supportToggle.onchange = () => setD9(supportToggle.checked);
  jump.onchange = () => {
    if (jump.value) d9.select(jump.value,true);
    jump.value = '';
    jump.blur();
  };
  scaleButtons.forEach((btn,i) => { btn.onclick = () => setScale(Boolean(i)); });
  syncViewOptions();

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
      state.slicePosKm = state.sliceAxis === 'ew' ? -0.20 : -0.10; // aligned to step=0.02, across Gunsuri-saji on both axes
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

  for (const [id,key] of [['optConfOn','confOn'],['optDiagOn','diagOn'],['optV4On','v4On']]) {
    const input = analysisPanel.querySelector('#'+id);
    input.onchange = () => {
      state[key] = input.checked;
      syncShaderControls();
      syncLegend();
    };
  }

  syncShaderControls();
  syncLegend();

  return {
    syncTerrain() {
      syncWaterPlane();
      if (state.sliceOn) syncSlice();
    },
    syncStage() {
      syncViewOptions();
      syncWaterPlane();
      syncLegend();
      syncProbeStage();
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
    hideProbe() {
      probeEl?.classList.remove('show');
    },
    cleanup() {
      clearSliceLines();
      scene.remove(sliceLineGroup);
      analysisPanel.classList.remove('open');
      analysisPanel.innerHTML = '';
      if (slicePanelEl) { slicePanelEl.classList.remove('open'); slicePanelEl.innerHTML = ''; }
      if (deltaLegendEl) { deltaLegendEl.classList.remove('open'); deltaLegendEl.innerHTML = ''; }
      if (probeEl) { probeEl.classList.remove('show'); probeEl.innerHTML = ''; }
      if (analysisBtn) analysisBtn.classList.remove('active');
    },
  };
}
