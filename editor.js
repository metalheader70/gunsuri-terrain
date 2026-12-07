/**
 * Paper Terrain — Top-Right Video Production Console & 3D Flight-Path Visualizer
 * (loaded in-place ONLY when Studio is toggled ON via local studio.mjs).
 * Shares the unified bottom #horizonDock, C-infinity flight engine (flight.js),
 * and universal 1x pacing controls with Explore.
 */
import { sampleFlightCam } from './flight.js';
import { renderBrowserMp4, isBrowserRenderSupported } from './browser_render.js';

const EDITOR_CSS = `
  .studio-pop-wrap { position: relative; display: inline-flex; align-items: center; }
  .studio-btn { height: 32px; padding: 0 10px; font-size: 11.5px; color: #D8D2C8; border: 1px solid rgba(255,255,255,0.12); }
  .studio-btn:hover { background: rgba(255,255,255,0.09); color: #FFF; }
  .studio-btn.muted-off { color: #8A857E; }
  .save-btn { height: 32px; padding: 0 10px; font-size: 11.5px; border: 1px solid rgba(255,255,255,0.12); color: #8A857E; display: none; }
  .save-btn.dirty { display: inline-flex; background: #F5F2EC; border-color: #F5F2EC; color: #121212; }
  .save-btn.dirty:hover { background: #FFF; color: #000; }
  .revert-btn { height: 32px; padding: 0 9px; font-size: 11.5px; color: #D68470; border: 1px solid rgba(214,132,112,0.28); display: none; }
  .revert-btn.show { display: inline-flex; }
  .render-btn { height: 32px; background: #DA623E; border: 1px solid #DA623E; color: #FFF; padding: 0 13px; font-size: 11.5px; border-radius: 5px; flex-shrink: 0; }
  .render-btn:hover { background: #E4714E; border-color: #E4714E; color: #FFF; }
  .render-btn:disabled { opacity: 0.45; cursor: default; pointer-events: none; }

  /* Places Checklist Popover (opens downward from top-right console) */
  .place-chk { appearance: none; -webkit-appearance: none; width: 14px; height: 14px; margin: 2px 0 0; border: 1px solid #4A4844; border-radius: 3px; background: transparent; cursor: pointer; position: relative; flex-shrink: 0; }
  .place-chk:checked { background: #DA623E; border-color: #DA623E; }
  .place-chk:checked::after { content: ''; position: absolute; left: 4px; top: 1px; width: 4px; height: 8px; border: solid #FFF; border-width: 0 1.6px 1.6px 0; transform: rotate(42deg); }
  .ev-pop { position: absolute; top: calc(100% + 8px); right: 0; width: 356px; max-height: 58vh; display: none; flex-direction: column; z-index: 50; box-shadow: 0 14px 36px rgba(0,0,0,0.55); overflow: hidden; }
  .ev-pop.open { display: flex; }
  .ev-pop-hdr { padding: 10px 14px; border-bottom: 1px solid rgba(255,255,255,0.09); font-size: 11px; color: #9A958E; text-transform: uppercase; letter-spacing: 0.05em; display: flex; justify-content: space-between; align-items: center; }
  .ev-pop-list { overflow-y: auto; padding: 6px 0; }
  .ev-pop-list.dimmed { opacity: 0.36; pointer-events: none; }
  .ev-pop-row { padding: 7px 12px; display: grid; grid-template-columns: 18px 54px 1fr; gap: 8px; align-items: start; font-size: 12.5px; }
  .ev-pop-row:hover { background: rgba(255,255,255,0.04); }
  .ev-pop-yr { font-family: 'GSM', monospace; font-size: 11.5px; color: #9A958E; padding-top: 2px; }
  .ev-pop-cap { color: #E2DDD4; line-height: 1.35; outline: none; }
  .ev-pop-cap:focus { color: #FFF; background: rgba(255,255,255,0.07); padding: 1px 4px; border-radius: 2px; }

  /* Export Video Popover (opens downward from top-right console) */
  .render-pop { position: absolute; top: calc(100% + 8px); right: 0; width: 256px; padding: 12px 14px; display: none; flex-direction: column; gap: 10px; z-index: 55; box-shadow: 0 14px 36px rgba(0,0,0,0.55); }
  .render-pop.open { display: flex; }
  .sp-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 13px; color: #EAE5DC; }
  .sp-hdr-sub { font-family: 'GSM', monospace; font-size: 11.5px; color: #8A857E; }
  .rp-seg { display: grid; grid-template-columns: repeat(4, 1fr); gap: 3px; background: #181818; padding: 2px; border-radius: 5px; border: 1px solid #262626; }
  .rp-seg.two { grid-template-columns: repeat(2, 1fr); }
  .rp-opt { border: 0; border-radius: 4px; padding: 5px 4px; font-family: 'GSM', monospace; font-size: 11px; color: #A8A298; background: transparent; }
  .rp-opt:hover { color: #FFF; background: rgba(255,255,255,0.06); }
  .rp-opt.active { background: #F5F2EC; color: #121212; }
  .rp-bar { width: 100%; height: 3px; background: rgba(255,255,255,0.14); border-radius: 2px; overflow: hidden; }
  .rp-fill { height: 100%; background: #DA623E; width: 0%; transition: width 0.25s; }
  .rp-status { font-family: 'GSM', monospace; font-size: 10.5px; color: #B8B2A8; }

  .crop-overlay { position: absolute; inset: 0; pointer-events: none; z-index: 12; overflow: hidden; }
  .crop-frame { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); pointer-events: none; }
  .crop-tag { position: absolute; top: 8px; right: 10px; font-family: 'GSM', monospace; font-size: 10px; color: rgba(255,255,255,0.62); text-shadow: 0 1px 3px rgba(0,0,0,0.65); letter-spacing: 0.04em; }
`;

export function mountEditor(ctx) {
  const { THREE, scene, elevAtKm, consoleSlot } = ctx;
  const ac = new AbortController();
  const { signal } = ac;

  const styleEl = document.createElement('style');
  styleEl.textContent = EDITOR_CSS;
  document.head.appendChild(styleEl);

  // Build expanded Top-Right Video Production Console inside #studioConsoleSlot
  consoleSlot.innerHTML = `
    <div id="studioViewModeSeg" class="glass seg">
      <button id="vmCameraBtn" class="seg-btn active" title="Ride inside the film camera">Camera</button>
      <button id="vmPathBtn" class="seg-btn" title="3D overview of the flight spline, camera frustum, and all captions">3D Path</button>
    </div>
    <div id="studioAspectSeg" class="glass seg">
      <button class="seg-btn active" data-a="1:1">1:1</button>
      <button class="seg-btn" data-a="16:9">16:9</button>
      <button class="seg-btn" data-a="4:3">4:3</button>
      <button class="seg-btn" data-a="9:16">9:16</button>
    </div>
    <div class="studio-pop-wrap">
      <button id="placesPopBtn" class="glass studio-btn" title="Choose which places appear in the rendered video">Places</button>
      <div id="evPop" class="glass ev-pop">
        <div class="ev-pop-hdr">
          <span id="evPopCount">Places in Video</span>
          <div style="display:flex;align-items:center;gap:8px;">
            <input id="placesMasterSw" type="checkbox" class="sw" checked title="Temporarily hide all places for a pure map tour without losing your selections" />
            <button id="evPopClose" class="icon-btn"><svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
          </div>
        </div>
        <div id="evPopList" class="ev-pop-list"></div>
      </div>
    </div>
    <button id="revertBtn" class="glass revert-btn" title="Discard unsaved changes">Revert</button>
    <button id="saveBtn" class="glass save-btn" title="Save to story.json (Cmd+S)"><span id="saveText">Save</span></button>
    <div class="studio-pop-wrap">
      <button id="renderBtn" class="render-btn" title="Render MP4 video">Render</button>
      <div id="renderPop" class="glass render-pop">
        <div class="sp-hdr"><span>Export Video</span><span id="rpDim" class="sp-hdr-sub">1440×1440</span></div>
        <div class="rp-seg" id="rpAspect">
          <button class="rp-opt active" data-a="1:1">1:1</button>
          <button class="rp-opt" data-a="16:9">16:9</button>
          <button class="rp-opt" data-a="4:3">4:3</button>
          <button class="rp-opt" data-a="9:16">9:16</button>
        </div>
        <div class="rp-seg two" id="rpRes">
          <button class="rp-opt" data-r="1080">1080p</button>
          <button class="rp-opt active" data-r="1440">1440p</button>
        </div>
        <div id="rpProgWrap" style="display:none;flex-direction:column;gap:5px;">
          <div class="rp-bar"><div id="rpFill" class="rp-fill"></div></div>
          <div id="rpStatus" class="rp-status">Starting…</div>
        </div>
        <button id="rpGoBtn" class="render-btn" style="width:100%;">Render MP4</button>
        <a id="rpDlLink" href="./api/render/download" style="display:none;text-align:center;padding:6px 10px;border-radius:5px;background:#F5F2EC;color:#121212;font-size:11.5px;text-decoration:none;">Download MP4</a>
      </div>
    </div>
  `;

  const aspectBar = document.getElementById('studioAspectSeg');
  const evPop = document.getElementById('evPop');
  const renderPop = document.getElementById('renderPop');
  const cropOverlay = document.createElement('div');
  cropOverlay.className = 'crop-overlay';
  cropOverlay.innerHTML = '<div id="cropFrame" class="crop-frame"><span id="cropTag" class="crop-tag">1:1 · 1440p</span></div>';
  document.getElementById('viewport').appendChild(cropOverlay);

  const ASPECT_RATIOS = { '1:1': 1, '16:9': 16 / 9, '4:3': 4 / 3, '9:16': 9 / 16 };
  const useBrowserExport = !ctx.isLocalServer || new URLSearchParams(window.location.search).get('browserRender') === '1';
  let renderAspect = '1:1', renderRes = useBrowserExport ? 1080 : 1440, pathOverview = false;
  if (useBrowserExport) {
    consoleSlot.querySelectorAll('#rpRes .rp-opt').forEach(x => x.classList.toggle('active', Number(x.dataset.r) === renderRes));
  }

  function updateStageBadge() {
    const cf = document.getElementById('cropFrame');
    if (!cf) return;
    if (pathOverview) { cf.style.display = 'none'; return; }
    cf.style.display = 'block';
    const { w, h } = ctx.getStageRect ? ctx.getStageRect() : { w: 400, h: 400 };
    cf.style.width = `${w}px`;
    cf.style.height = `${h}px`;
    const tag = document.getElementById('cropTag');
    if (tag) tag.textContent = `${renderAspect} · ${renderRes}p`;
  }
  function updateCropGuide() {
    if (ctx.setForcedAspect) ctx.setForcedAspect(pathOverview ? null : (ASPECT_RATIOS[renderAspect] || 1));
    updateStageBadge();
  }
  window.addEventListener('stage-resize', updateStageBadge, { signal });
  updateCropGuide();

  // --- Places Selection State (non-destructive master switch + explicit Save/Revert) ---
  const placeYrNum = p => { const m = String(p.year || '').match(/\d{4}/); return m ? parseInt(m[0], 10) : 1600; };
  const getSavedEventsList = () => {
    const st = ctx.getStory();
    if (st.studioSettings?.showPlaces === false && Array.isArray(st._savedEvents)) return st._savedEvents;
    return st.historicalEvents || [];
  };
  const matchEvent = pl => getSavedEventsList().find(ev =>
    (Math.abs((ev.xKm ?? 0) - (pl.xKm ?? 0)) < 0.08 && Math.abs((ev.zKm ?? 0) - (pl.zKm ?? 0)) < 0.08 && placeYrNum(ev) === placeYrNum(pl)) ||
    String(ev.caption || '').toLowerCase() === String(pl.caption || '').toLowerCase()
  );

  let savedSnapshot = JSON.stringify(ctx.getStory());
  const isDirty = () => JSON.stringify(ctx.getStory()) !== savedSnapshot;
  function syncDirtyUI() {
    const dirty = isDirty();
    document.getElementById('saveBtn')?.classList.toggle('dirty', dirty && Boolean(ctx.isLocalServer));
    document.getElementById('revertBtn')?.classList.toggle('show', dirty);
    const st = document.getElementById('saveText');
    if (st) st.textContent = 'Save';
  }

  function bakeStoryWithPacing() {
    const story = ctx.getStory();
    const showPlaces = story.studioSettings?.showPlaces !== false;
    const savedEvs = [...getSavedEventsList()];
    if (!showPlaces) story._savedEvents = savedEvs;
    else delete story._savedEvents;
    const pacing = ctx.getPacing();
    story.studioSettings = { cameraSpeed: pacing.cameraSpeed, captionHold: pacing.captionHold, showPlaces };
    ctx.rebuildPlan(savedEvs, { showPlaces, applyToStory: true });
    return story;
  }

  async function saveStoryNow(force = false) {
    if (!force && !isDirty()) return;
    const saveText = document.getElementById('saveText');
    if (saveText) saveText.textContent = 'Saving…';
    bakeStoryWithPacing();
    const payload = JSON.stringify(ctx.getStory());
    const r = await fetch(`./api/story${ctx.pq}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
    if (r.ok) { savedSnapshot = payload; syncDirtyUI(); }
  }

  function doRevert() {
    if (!isDirty()) return;
    ctx.setStory(JSON.parse(savedSnapshot));
    const st = ctx.getStory();
    const showPlaces = st.studioSettings?.showPlaces !== false;
    ctx.rebuildPlan([...getSavedEventsList()], { showPlaces });
    renderPlacesPopover();
    syncPlacesButtonUI();
    ctx.syncFilmTime(Math.min(ctx.getCurT(), ctx.getPlan()?.duration || 75), true);
    syncDirtyUI();
  }

  document.getElementById('saveBtn').onclick = () => saveStoryNow(false);
  document.getElementById('revertBtn').onclick = doRevert;

  // --- Aspect / Resolution / Render Popover ---
  const getRenderDims = () => {
    const even = n => Math.round(n / 2) * 2;
    const map = { '1:1': [even(renderRes), even(renderRes)], '16:9': [even(renderRes*16/9), even(renderRes)], '4:3': [even(renderRes*4/3), even(renderRes)], '9:16': [even(renderRes), even(renderRes*16/9)] };
    return map[renderAspect] || [even(renderRes), even(renderRes)];
  };
  const calcDimLabel = () => {
    const [w, h] = getRenderDims();
    const el = document.getElementById('rpDim');
    if (el) el.textContent = `${w}×${h}`;
  };
  calcDimLabel();
  const setAspect = a => {
    renderAspect = a;
    consoleSlot.querySelectorAll('#rpAspect .rp-opt, #studioAspectSeg .seg-btn').forEach(x => x.classList.toggle('active', x.dataset.a === a));
    updateCropGuide(); calcDimLabel();
  };
  consoleSlot.querySelectorAll('#rpAspect .rp-opt, #studioAspectSeg .seg-btn').forEach(b => b.onclick = () => setAspect(b.dataset.a));
  consoleSlot.querySelectorAll('#rpRes .rp-opt').forEach(b => b.onclick = () => {
    renderRes = parseInt(b.dataset.r, 10);
    consoleSlot.querySelectorAll('#rpRes .rp-opt').forEach(x => x.classList.toggle('active', x === b));
    updateCropGuide(); calcDimLabel();
  });

  document.getElementById('renderBtn').onclick = e => {
    e.stopPropagation();
    evPop.classList.remove('open');
    document.getElementById('pacePop')?.classList.remove('open');
    renderPop.classList.toggle('open');
  };
  renderPop.onclick = e => e.stopPropagation();

  let pollTimer = null, browserRenderAbort = null, lastBlobUrl = null, lastAutoDlName = '';
  if (useBrowserExport && !isBrowserRenderSupported()) {
    const goBtn = document.getElementById('rpGoBtn');
    const progWrap = document.getElementById('rpProgWrap');
    const stEl = document.getElementById('rpStatus');
    if (goBtn) goBtn.disabled = true;
    if (progWrap) progWrap.style.display = 'flex';
    if (stEl) stEl.textContent = 'Requires Chrome, Edge, or Safari for in-browser MP4 export.';
  }

  async function pollRenderStatus() {
    const st = await fetch('./api/render/status').then(r => r.json());
    const progWrap = document.getElementById('rpProgWrap'), fill = document.getElementById('rpFill');
    const stEl = document.getElementById('rpStatus'), goBtn = document.getElementById('rpGoBtn'), dl = document.getElementById('rpDlLink'), mainBtn = document.getElementById('renderBtn');
    if (!progWrap) return;
    progWrap.style.display = 'flex';
    fill.style.width = `${st.pct}%`;
    if (st.running) {
      stEl.textContent = st.stage === 'muxing' ? 'Muxing 48 kHz audio…' : (st.total ? `Rendering ${st.pct}% (${st.frame}/${st.total})` : 'Starting headless Chrome…');
      mainBtn.textContent = `${st.pct}%`; goBtn.disabled = true; dl.style.display = 'none';
    } else {
      clearInterval(pollTimer); pollTimer = null; goBtn.disabled = false; mainBtn.textContent = 'Render';
      if (st.stage === 'done') {
        const fname = st.fileName || 'place_story.mp4';
        stEl.textContent = `Done · ${fname}`;
        dl.href = `./api/render/download?t=${Date.now()}`;
        dl.download = fname;
        dl.style.display = 'block';
        if (lastAutoDlName !== fname) {
          lastAutoDlName = fname;
          const a = document.createElement('a'); a.href = dl.href; a.download = fname; a.click();
        }
      }
      else if (st.stage === 'error') { stEl.textContent = `Error: ${(st.error || '').slice(0, 80)}`; }
    }
  }

  document.getElementById('rpGoBtn').onclick = async () => {
    const progWrap = document.getElementById('rpProgWrap'), fill = document.getElementById('rpFill');
    const stEl = document.getElementById('rpStatus'), goBtn = document.getElementById('rpGoBtn'), dl = document.getElementById('rpDlLink'), mainBtn = document.getElementById('renderBtn');

    if (useBrowserExport) {
      if (browserRenderAbort) {
        browserRenderAbort.abort();
        return;
      }
      browserRenderAbort = new AbortController();
      const wasPath = pathOverview;
      if (wasPath) setViewMode(false);
      bakeStoryWithPacing();
      const plan = ctx.getPlan();
      const [W, H] = getRenderDims();
      const fileName = `${ctx.placeId || 'paper-terrain'}_${renderAspect.replace(':', 'x')}_${renderRes}p.mp4`;
      progWrap.style.display = 'flex';
      dl.style.display = 'none';
      fill.style.width = '2%';
      goBtn.textContent = 'Cancel Render';
      try {
        const blob = await renderBrowserMp4({
          canvas: ctx.canvas, plan, lat: ctx.lat, lon: ctx.lon, width: W, height: H, fps: 30,
          beginExport: ctx.beginExport, renderExactFrame: ctx.renderExactFrame, endExport: ctx.endExport,
          signal: browserRenderAbort.signal,
          onProgress: p => {
            fill.style.width = `${p.pct}%`;
            stEl.textContent = p.text;
            mainBtn.textContent = p.stage === 'done' ? 'Render' : `${p.pct}%`;
          },
        });
        if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
        lastBlobUrl = URL.createObjectURL(blob);
        const mb = (blob.size / 1048576).toFixed(1);
        stEl.textContent = `Done · ${fileName} (${mb} MB)`;
        dl.href = lastBlobUrl; dl.download = fileName; dl.style.display = 'block';
        // Trigger immediate download
        const a = document.createElement('a'); a.href = lastBlobUrl; a.download = fileName; a.click();
      } catch (e) {
        if (e?.name === 'AbortError') {
          stEl.textContent = 'Cancelled.';
        } else {
          stEl.textContent = `Error: ${String(e?.message || e).slice(0, 90)}`;
        }
      } finally {
        browserRenderAbort = null;
        goBtn.textContent = 'Render MP4';
        mainBtn.textContent = 'Render';
        if (wasPath) setViewMode(true);
      }
      return;
    }

    // Local studio.mjs server render
    lastAutoDlName = '';
    await saveStoryNow(true);
    const r = await fetch(`./api/render${ctx.pq}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ aspect: renderAspect, res: renderRes }) });
    if (r.ok) {
      dl.style.display = 'none';
      clearInterval(pollTimer);
      pollRenderStatus();
      pollTimer = setInterval(pollRenderStatus, 750);
    }
  };

  // --- 3D Flight-Path Visualizer Group (rebuilds live whenever Places or universal 1x Pacing change!) ---
  function camPoseToPos(c) {
    const eR = c.elev * Math.PI / 180, aR = c.azim * Math.PI / 180, hr = c.dist * Math.cos(eR);
    return new THREE.Vector3(c.lx + Math.sin(aR) * hr, c.ly + c.dist * Math.sin(eR), c.lz + Math.cos(aR) * hr);
  }

  const vizGroup = new THREE.Group();
  vizGroup.visible = false;
  scene.add(vizGroup);
  const pathStaticGroup = new THREE.Group();
  vizGroup.add(pathStaticGroup);

  function rebuildPathViz() {
    while (pathStaticGroup.children.length) {
      const ch = pathStaticGroup.children[0];
      if (ch.geometry) ch.geometry.dispose();
      pathStaticGroup.remove(ch);
    }
    const plan = ctx.getPlan();
    if (!plan || !plan.flightPath?.length) return;
    const dur = plan.duration || 75;
    const samples = 240, camPts = [], tgtPts = [];
    for (let i = 0; i <= samples; i++) {
      const c = sampleFlightCam(plan.flightPath, (i / samples) * dur, ctx.KM_TO_WORLD);
      camPts.push(camPoseToPos(c));
      tgtPts.push(new THREE.Vector3(c.lx, c.ly + 0.08, c.lz));
    }
    const camCurve = new THREE.CatmullRomCurve3(camPts);
    pathStaticGroup.add(new THREE.Mesh(new THREE.TubeGeometry(camCurve, 280, 0.068, 8, false), new THREE.MeshBasicMaterial({ color: 0xFF6B42 })));
    const tgtCurve = new THREE.CatmullRomCurve3(tgtPts);
    pathStaticGroup.add(new THREE.Mesh(new THREE.TubeGeometry(tgtCurve, 200, 0.024, 6, false), new THREE.MeshBasicMaterial({ color: 0xF5F2EC, transparent: true, opacity: 0.55 })));

    const pinMat = new THREE.MeshBasicMaterial({ color: 0xDA623E });
    const stemMat = new THREE.MeshBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.72 });
    for (const ev of (plan.events || [])) {
      const xW = ev.xKm * ctx.KM_TO_WORLD, zW = ev.zKm * ctx.KM_TO_WORLD, yG = elevAtKm ? elevAtKm(ev.xKm, ev.zKm) : 0.1;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.45, 8), stemMat);
      stem.position.set(xW, yG + 0.225, zW);
      pathStaticGroup.add(stem);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.065, 16, 16), pinMat);
      dot.position.set(xW, yG + 0.48, zW);
      pathStaticGroup.add(dot);
    }
  }

  const frustumGroup = new THREE.Group();
  vizGroup.add(frustumGroup);
  {
    const s = 0.52, d = 0.95;
    const v = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-s,  s, -d), new THREE.Vector3( s,  s, -d),
      new THREE.Vector3( s, -s, -d), new THREE.Vector3(-s, -s, -d),
    ];
    const edges = [0,1, 0,2, 0,3, 0,4, 1,2, 2,3, 3,4, 4,1];
    frustumGroup.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(edges.map(idx => v[idx])), new THREE.LineBasicMaterial({ color: 0xFFFFFF })));
    frustumGroup.add(new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 14), new THREE.MeshBasicMaterial({ color: 0xFFFFFF })));
  }
  const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  vizGroup.add(new THREE.Line(rayGeo, new THREE.LineBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.45 })));

  const ovCam = { lx: 0, ly: 0.4, lz: 0, dist: 27.5, elev: 42, azim: -32 };
  function setViewMode(isPath) {
    pathOverview = isPath;
    ctx.setStudioPathOverview(isPath);
    document.getElementById('vmCameraBtn')?.classList.toggle('active', !isPath);
    document.getElementById('vmPathBtn')?.classList.toggle('active', isPath);
    if (aspectBar) aspectBar.style.display = isPath ? 'none' : 'inline-flex';
    vizGroup.visible = isPath;
    updateCropGuide();
    if (isPath) {
      if (ctx.camera) { ctx.camera.fov = 36; ctx.camera.updateProjectionMatrix(); }
      Object.assign(ctx.tgt, ovCam);
    } else {
      ctx.syncFilmTime(ctx.getCurT(), true);
    }
  }
  document.getElementById('vmCameraBtn').onclick = () => setViewMode(false);
  document.getElementById('vmPathBtn').onclick = () => setViewMode(true);

  // --- Places Checklist & Dimming Hook ---
  function syncPlacesButtonUI() {
    const st = ctx.getStory();
    const showP = st.studioSettings?.showPlaces !== false;
    const savedList = getSavedEventsList();
    const btn = document.getElementById('placesPopBtn');
    if (btn) {
      btn.textContent = showP ? `Places (${savedList.length})` : 'Places (Off)';
      btn.classList.toggle('muted-off', !showP);
    }
    const sw = document.getElementById('placesMasterSw');
    if (sw) sw.checked = showP;
  }

  function applyChoreography(evs, showPlaces, jumpToEv = null) {
    const story = ctx.getStory();
    if (!showPlaces) story._savedEvents = evs;
    else delete story._savedEvents;
    const pacing = ctx.getPacing();
    story.studioSettings = { cameraSpeed: pacing.cameraSpeed, captionHold: pacing.captionHold, showPlaces };
    const plan = ctx.rebuildPlan(evs, { showPlaces, applyToStory: true });
    renderPlacesPopover();
    syncPlacesButtonUI();
    syncDirtyUI();
    if (jumpToEv) {
      const matched = (plan.events || []).find(e =>
        Math.abs((e.xKm ?? 0) - (jumpToEv.xKm ?? 0)) < 0.08 &&
        Math.abs((e.zKm ?? 0) - (jumpToEv.zKm ?? 0)) < 0.08 &&
        placeYrNum(e) === placeYrNum(jumpToEv)
      );
      if (matched) {
        ctx.setFilmPlaying(false);
        ctx.syncFilmTime(Math.min(matched.tEnd - 0.6, matched.tStart + 0.85), true);
        return;
      }
    }
    ctx.syncFilmTime(Math.min(ctx.getCurT(), plan.duration || 60), true);
  }

  function togglePlace(pl, checked) {
    let evs = [...getSavedEventsList()];
    const existing = matchEvent(pl);
    if (!checked && existing) {
      evs = evs.filter(x => x !== existing);
    } else if (checked && !existing) {
      evs.push({
        year: pl.year, caption: pl.caption, xKm: pl.xKm, zKm: pl.zKm,
        panelYawDeg: pl.azim ?? 10.0, isAreaWide: false, tStart: 0, tEnd: 2.8, highlightWords: [], accentKind: 0,
      });
      evs.sort((a, b) => placeYrNum(a) - placeYrNum(b));
    }
    applyChoreography(evs, true, checked ? pl : null);
  }

  function renderPlacesPopover() {
    const list = document.getElementById('evPopList');
    if (!list) return;
    list.innerHTML = '';
    const st = ctx.getStory();
    const showP = st.studioSettings?.showPlaces !== false;
    const savedList = getSavedEventsList();
    list.classList.toggle('dimmed', !showP);
    const hdr = document.getElementById('evPopCount');
    if (hdr) hdr.textContent = showP ? `Places in Video (${savedList.length})` : `Places Paused (${savedList.length} saved)`;
    for (const pl of ctx.places) {
      const ev = matchEvent(pl);
      const row = document.createElement('div');
      row.className = 'ev-pop-row';
      row.innerHTML = `<input type="checkbox" class="place-chk" ${ev ? 'checked' : ''} /><span class="ev-pop-yr">${String(pl.year || '').replace(':', '')}</span><span class="ev-pop-cap" contenteditable="true" spellcheck="false">${ev ? ev.caption : pl.caption}</span>`;
      row.querySelector('.place-chk').onchange = e => togglePlace(pl, e.target.checked);
      const capEl = row.querySelector('.ev-pop-cap');
      capEl.onblur = () => {
        const txt = capEl.textContent.trim(); if (!txt) return;
        pl.caption = txt;
        const curEv = matchEvent(pl);
        if (curEv) {
          curEv.caption = txt;
          ctx.rebuildPlan([...getSavedEventsList()], { showPlaces: ctx.getStory().studioSettings?.showPlaces !== false });
          syncDirtyUI();
        }
      };
      list.appendChild(row);
    }
  }

  document.getElementById('placesMasterSw').onchange = e => {
    applyChoreography([...getSavedEventsList()], e.target.checked);
  };
  document.getElementById('evPopClose').onclick = () => evPop.classList.remove('open');
  evPop.onclick = e => e.stopPropagation();
  document.getElementById('placesPopBtn').onclick = e => {
    e.stopPropagation();
    renderPop.classList.remove('open');
    document.getElementById('pacePop')?.classList.remove('open');
    renderPlacesPopover();
    syncPlacesButtonUI();
    evPop.classList.toggle('open');
  };

  // Wire shared Explorer hooks
  ctx.setStudioFilter(pl => {
    const st = ctx.getStory();
    if (st.studioSettings?.showPlaces === false) return false;
    return Boolean(matchEvent(pl));
  });
  ctx.setStudioTimeSync((t, c) => {
    const pCam = camPoseToPos(c);
    const pTgt = new THREE.Vector3(c.lx, c.ly, c.lz);
    frustumGroup.position.copy(pCam);
    frustumGroup.lookAt(pTgt);
    rayGeo.setFromPoints([pCam, pTgt]);
  });
  ctx.setStudioPlanHook(() => rebuildPathViz());

  ctx.setDragHook({
    onDown: () => { evPop.classList.remove('open'); renderPop.classList.remove('open'); return !pathOverview; },
    onMove: () => !pathOverview,
    onUp: () => { if (pathOverview) Object.assign(ovCam, ctx.tgt); },
  });
  ctx.setWheelHook(() => !pathOverview);

  window.addEventListener('click', () => { evPop.classList.remove('open'); renderPop.classList.remove('open'); }, { signal });
  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.getAttribute('contenteditable') === 'true') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveStoryNow(false); }
    if (e.key === 'Escape') { evPop.classList.remove('open'); renderPop.classList.remove('open'); }
  }, { signal });

  // Initial Studio sync: rebuild plan for curated Studio events, jump to 0.0s, render 3D path viz
  const initShowP = ctx.getStory().studioSettings?.showPlaces !== false;
  ctx.rebuildPlan([...getSavedEventsList()], { showPlaces: initShowP });
  syncPlacesButtonUI();
  syncDirtyUI();
  ctx.syncFilmTime(0, true);

  return function cleanup() {
    clearInterval(pollTimer);
    if (browserRenderAbort) { try { browserRenderAbort.abort(); } catch {} browserRenderAbort = null; }
    if (lastBlobUrl) { try { URL.revokeObjectURL(lastBlobUrl); } catch {} lastBlobUrl = null; }
    ac.abort();
    styleEl.remove();
    cropOverlay.remove();
    consoleSlot.innerHTML = '';
    while (pathStaticGroup.children.length) {
      const ch = pathStaticGroup.children[0];
      if (ch.geometry) ch.geometry.dispose();
      pathStaticGroup.remove(ch);
    }
    rayGeo.dispose();
    scene.remove(vizGroup);
  };
}
