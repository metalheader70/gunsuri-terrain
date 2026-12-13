/**
 * Paper Terrain · Scalable 3D Museum Home Gallery (scales cleanly to 100+ places).
 * Features:
 *   - Unbroken solid matte G3 Dove Grey studio floor where sculpted 3D landscapes emerge directly through the plane
 *   - Lightweight 512px preview_map.webp + 64x64 preview_dem.png streaming + persistent in-memory cache
 *   - Viewport distance culling (only visible tiles are drawn or cast shadows)
 *   - Unified sink-and-emerge transitions for First Load (~3.2s symmetrical), Return Home (~0.95s),
 *     Place Exit, Row <-> Grid toggle, and Grid column-count resize (zero sideways sliding!)
 */
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const clamp01 = x => clamp(x, 0, 1);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => { const d = e1 - e0; const t = clamp01(Math.abs(d) < 1e-9 ? (x >= e0 ? 1 : 0) : (x - e0) / d); return t * t * (3 - 2 * t); };

function buildSkirtGeo(geo, GRID, yBot, EDGE_H, THREE, cellValid = null) {
  const p = geo.attributes.position, verts = [], uvs = [];
  const addQuad = (a, b, u0, u1) => {
    const ax = p.getX(a), ay = p.getY(a), az = p.getZ(a);
    const bx = p.getX(b), by = p.getY(b), bz = p.getZ(b);
    const va = Math.max(0.1, (ay - yBot) / EDGE_H), vb = Math.max(0.1, (by - yBot) / EDGE_H);
    verts.push(ax, ay, az, ax, yBot, az, bx, by, bz,  bx, by, bz, ax, yBot, az, bx, yBot, bz);
    uvs.push(u0, va, u0, 0, u1, vb,  u1, vb, u0, 0, u1, 0);
  };
  if (cellValid) {
    const N = GRID - 1;
    const ok = (i, j) => i >= 0 && j >= 0 && i < N && j < N && cellValid[j * N + i];
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        if (!ok(i, j)) continue;
        const tl = j * GRID + i, tr = tl + 1, bl = (j + 1) * GRID + i, br = bl + 1;
        if (!ok(i, j - 1)) addQuad(tr, tl, (i + 1) / N, i / N);
        if (!ok(i, j + 1)) addQuad(bl, br, i / N, (i + 1) / N);
        if (!ok(i + 1, j)) addQuad(br, tr, (j + 1) / N, j / N);
        if (!ok(i - 1, j)) addQuad(tl, bl, j / N, (j + 1) / N);
      }
    }
  } else {
    const addSide = indices => {
      const n = indices.length - 1;
      for (let k = 0; k < n; k++) addQuad(indices[k], indices[k + 1], k / n, (k + 1) / n);
    };
    const south = [], north = [], east = [], west = [];
    for (let i = 0; i < GRID; i++) { south.push((GRID - 1) * GRID + i); north.push(GRID - 1 - i); }
    for (let j = 0; j < GRID; j++) { east.push((GRID - 1 - j) * GRID + (GRID - 1)); west.push(j * GRID); }
    addSide(south); addSide(east); addSide(north); addSide(west);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  sg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  sg.computeVertexNormals();
  return sg;
}

// Persistent in-memory Home preview cache so returning Home from any Place is <50ms with ZERO re-fetching!
const HOME_CACHE = (window.__paperHomeCache = window.__paperHomeCache || new Map());

export async function mountHomeGallery({
  THREE, renderer, placesList, isLocalServer, viewportEl, canvas,
  floorTex, paperEdgeTex, paperAudio, onEnterPlace,
  isReturn = false, returnPlaceId = '',
}) {
  const SLAB_SIZE = 10.8, EDGE_H = 0.26, Y_TABLE = -EDGE_H - 0.004;
  const STRIDE_X = 13.8;
  const GRID_STRIDE_X = SLAB_SIZE + 1.85;
  const GRID_STRIDE_Z = SLAB_SIZE + 3.65;
  const VIEW_KEY = 'paperTerrain.homeView';
  let viewMode = 'row';
  try { if (localStorage.getItem(VIEW_KEY) === 'grid') viewMode = 'grid'; } catch {}

  const ac = new AbortController();
  const { signal } = ac;
  let disposed = false;

  const scene = new THREE.Scene();
  const G3_BG = 0xB8B5AF;
  scene.background = new THREE.Color(G3_BG);
  scene.fog = new THREE.Fog(G3_BG, 68, 230);

  // Per-mount disposables (cached geometries & textures live in HOME_CACHE across SPA hops!)
  const disposables = [];
  const track = obj => { disposables.push(obj); return obj; };

  // One unbroken solid matte G3 Dove Grey studio floor (sculpted terrains physically break through this plane!)
  const floorSpan = Math.max(600, placesList.length * STRIDE_X + 360);
  const floorGeo = track(new THREE.PlaneGeometry(floorSpan, floorSpan));
  const floorMat = track(new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.92, metalness: 0.0 }));
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, Y_TABLE, 0);
  floor.receiveShadow = true;
  scene.add(floor);

  // Hushed museum lighting · exact same normalized sun vector as explorer.html (-13.5, 7.6, 5.2)
  const BASE_SUN = 1.72, BASE_FILL = 0.60, BASE_AMB = 0.24;
  const sunTarget = new THREE.Object3D();
  scene.add(sunTarget);
  const sun = new THREE.DirectionalLight(0xFFF6E6, BASE_SUN);
  sun.position.set(-27.0, 15.2, 10.4);
  sun.target = sunTarget;
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -32; sun.shadow.camera.right = 32; sun.shadow.camera.top = 24; sun.shadow.camera.bottom = -24;
  sun.shadow.bias = 0.0; sun.shadow.normalBias = 0.02; scene.add(sun);
  const fill = new THREE.HemisphereLight(0xFAF4EA, 0x8A7F70, BASE_FILL); scene.add(fill);
  const amb = new THREE.AmbientLight(0xFFF8EE, BASE_AMB); scene.add(amb);

  // Soft warm museum overhead spotlight + loose floor halo on the focused/hovered tile
  const spotTarget = new THREE.Object3D();
  scene.add(spotTarget);
  const hoverSpot = new THREE.SpotLight(0xFFF9EE, 0.0, 56, 0.50, 0.88, 1.15);
  hoverSpot.position.set(0, 14.5, 1.5);
  hoverSpot.target = spotTarget;
  scene.add(hoverSpot);

  const haloCanvas = document.createElement('canvas'); haloCanvas.width = 256; haloCanvas.height = 256;
  const hctx = haloCanvas.getContext('2d');
  const hGrad = hctx.createRadialGradient(128, 128, 24, 128, 128, 128);
  hGrad.addColorStop(0.0, 'rgba(255, 251, 242, 0.30)');
  hGrad.addColorStop(0.46, 'rgba(255, 249, 238, 0.13)');
  hGrad.addColorStop(0.76, 'rgba(255, 248, 236, 0.03)');
  hGrad.addColorStop(1.0, 'rgba(255, 248, 236, 0.0)');
  hctx.fillStyle = hGrad; hctx.fillRect(0, 0, 256, 256);
  const haloTex = track(new THREE.CanvasTexture(haloCanvas)); haloTex.colorSpace = THREE.SRGBColorSpace;
  const haloMat = track(new THREE.MeshBasicMaterial({ map: haloTex, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending }));
  const haloMesh = new THREE.Mesh(track(new THREE.PlaneGeometry(SLAB_SIZE * 1.9, SLAB_SIZE * 1.9)), haloMat);
  haloMesh.rotation.x = -Math.PI / 2;
  haloMesh.position.set(0, Y_TABLE + 0.008, 0);
  haloMesh.renderOrder = 2; haloMesh.visible = true;
  scene.add(haloMesh);

  // Projected white keyline selection rectangle flat on the floor
  const keylineGroup = new THREE.Group();
  const kSize = SLAB_SIZE + 0.86, kThick = 0.085;
  const keyMat = track(new THREE.MeshBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.0, depthWrite: false }));
  const keyGlowMat = track(new THREE.MeshBasicMaterial({ color: 0xFFFFFF, transparent: true, opacity: 0.0, depthWrite: false }));
  const addBar = (w, d, x, z, mat) => {
    const m = new THREE.Mesh(track(new THREE.PlaneGeometry(w, d)), mat);
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0, z); m.renderOrder = 3;
    keylineGroup.add(m);
  };
  for (const [th, mat] of [[kThick, keyMat], [kThick * 3.0, keyGlowMat]]) {
    const h = kSize * 0.5;
    addBar(kSize + th, th, 0, -h, mat);
    addBar(kSize + th, th, 0,  h, mat);
    addBar(th, kSize - th, -h, 0, mat);
    addBar(th, kSize - th,  h, 0, mat);
  }
  keylineGroup.position.set(0, Y_TABLE + 0.014, 0);
  keylineGroup.visible = true;
  scene.add(keylineGroup);

  // Shared blank archival paper texture for all museum placards (saves N CanvasTextures!)
  const blankCardCanvas = document.createElement('canvas'); blankCardCanvas.width = 128; blankCardCanvas.height = 64;
  {
    const g = blankCardCanvas.getContext('2d');
    g.fillStyle = '#F5F2EC'; g.fillRect(0, 0, 128, 64);
    g.fillStyle = 'rgba(120, 112, 100, 0.04)';
    for (let y = 0; y < 64; y += 4) g.fillRect(0, y, 128, 1);
  }
  const sharedCardPaperTex = track(new THREE.CanvasTexture(blankCardCanvas));
  sharedCardPaperTex.colorSpace = THREE.SRGBColorSpace;

  function createMuseumCard(title) {
    const hasHangul = /[\uAC00-\uD7A3]/.test(String(title || ''));
    const label = hasHangul ? String(title || '') : String(title || '').toUpperCase();
    const g = new THREE.Group();
    const tc = document.createElement('canvas');
    const tctx = tc.getContext('2d');
    const fSz = hasHangul ? 30 : 34, padX = 42, padY = 26, tracking = hasHangul ? 1.5 : 4.2;
    const cardFont = hasHangul
      ? `600 ${fSz}px GS, "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif`
      : `500 ${fSz}px GSM, monospace`;

    tctx.font = cardFont;
    let fullTextW = 0;
    for (let i = 0; i < label.length; i++) fullTextW += tctx.measureText(label[i]).width + (i < label.length - 1 ? tracking : 0);

    const cw = Math.max(360, Math.min(1280, Math.ceil(fullTextW + padX * 2)));
    const ch = Math.ceil(padY * 2 + fSz * 1.25);
    tc.width = cw; tc.height = ch;
    tctx.font = cardFont;
    tctx.textAlign = 'left'; tctx.textBaseline = 'middle';
    tctx.fillStyle = '#242220';
    let txX = (cw - fullTextW) * 0.5;
    for (let i = 0; i < label.length; i++) {
      tctx.fillText(label[i], txX, ch * 0.5 + 1);
      txX += tctx.measureText(label[i]).width + tracking;
    }
    const inkTx = track(new THREE.CanvasTexture(tc)); inkTx.colorSpace = THREE.SRGBColorSpace; inkTx.anisotropy = 8;

    const pxToW = 0.0080;
    const cardW = cw * pxToW, cardD = ch * pxToW, cardH = 0.11;
    const topMat = track(new THREE.MeshStandardMaterial({ map: sharedCardPaperTex, roughness: 0.90, metalness: 0.0, transparent: true, opacity: 1.0 }));
    const edgeMat = track(new THREE.MeshStandardMaterial({ map: paperEdgeTex, roughness: 0.88, metalness: 0.0, transparent: true, opacity: 1.0 }));
    const cardGeo = track(new THREE.BoxGeometry(cardW, cardH, cardD));
    const cardMesh = new THREE.Mesh(cardGeo, [edgeMat, edgeMat, topMat, edgeMat, edgeMat, edgeMat]);
    cardMesh.position.set(0, Y_TABLE + cardH * 0.5, 0);
    cardMesh.castShadow = true; cardMesh.receiveShadow = true;
    g.add(cardMesh);

    const textMat = track(new THREE.MeshBasicMaterial({ map: inkTx, transparent: true, opacity: 0.0, depthWrite: false }));
    const textMesh = new THREE.Mesh(track(new THREE.PlaneGeometry(cardW, cardD)), textMat);
    textMesh.rotation.x = -Math.PI / 2;
    textMesh.position.set(0, Y_TABLE + cardH + 0.003, 0);
    textMesh.renderOrder = 4;
    g.add(textMesh);
    return { group: g, mesh: cardMesh, topMat, edgeMat, textMat };
  }

  // Responsive 4-across (or capped to placesList.length for focused 3-slab galleries)
  const getGridCols = () => {
    const w = viewportEl.clientWidth || 1280;
    const maxCols = w < 700 ? 2 : (w < 1040 ? 3 : 4);
    return Math.min(Math.max(1, placesList.length), maxCols);
  };
  let activeGridCols = getGridCols();
  const getGridPos = (idx, cols = activeGridCols) => {
    const col = idx % cols, row = Math.floor(idx / cols);
    return {
      x: (col - (cols - 1) * 0.5) * GRID_STRIDE_X,
      z: row * GRID_STRIDE_Z,
    };
  };

  // Synchronous lightweight tile scaffold (zero blocking before Frame 1!)
  const allHitMeshes = [];
  const tiles = placesList.map((p, idx) => {
    const rowX = idx * STRIDE_X, rowZ = 0;
    const gp = getGridPos(idx);
    const initX = viewMode === 'grid' ? gp.x : rowX;
    const initZ = viewMode === 'grid' ? gp.z : rowZ;

    const tileGroup = new THREE.Group();
    tileGroup.position.set(initX, 0, initZ);

    const maxElev = Number(p.maxElev || 0.55);
    const dropY = maxElev + EDGE_H + 0.22;
    const slabGroup = new THREE.Group();
    const isReturnTarget = isReturn && returnPlaceId && p.id === returnPlaceId;
    slabGroup.position.set(0, isReturnTarget ? 0 : -dropY, 0);
    tileGroup.add(slabGroup);

    const sign = createMuseumCard(p.id === 'gunsuri-b2'
      ? '군수리사지 B-2 · 연속면 (검토용) · 11.0'
      : (p.title || p.id) + '  ·  재구축 11.0');
    sign.group.position.set(0, 0, viewMode === 'grid' ? SLAB_SIZE * 0.5 + 1.48 : SLAB_SIZE * 0.5 + 1.05);
    sign.group.scale.setScalar(viewMode === 'grid' ? 1.46 : 1.0);
    if (isReturnTarget) sign.textMat.opacity = 1.0;
    sign.mesh.userData.tileIdx = idx;
    tileGroup.add(sign.group);
    allHitMeshes.push(sign.mesh);

    scene.add(tileGroup);
    return {
      idx, id: p.id, title: p.title || p.id, hasPreview: Boolean(p.hasPreview),
      previewGrid: Number(p.previewGrid || 96),
      lat: p.lat ?? 42.4604, lon: p.lon ?? -71.3489, maxElev,
      rowX, rowZ, gx: initX, gz: initZ,
      group: tileGroup, slabGroup, dropY, isReturnTarget,
      loaded: false, loadedAt: -1, riseP: isReturnTarget ? 1.0 : 0.0,
      morphStartY: 0, morphStartOp: 1, morphStartTxt: 1, enterStartY: 0,
      topMat: null, sideMat: null, sign,
    };
  });

  // Fast cached asset loader with automatic retry (resilient against online CDN hiccups)
  const loadImg = (url, retries = 2) => new Promise((res, rej) => {
    const attempt = left => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = err => {
        if (left > 0 && !disposed) setTimeout(() => attempt(left - 1), 650);
        else rej(err);
      };
      im.src = url;
    };
    attempt(retries);
  });

  async function hydrateTile(t) {
    if (t.loaded || t.loading || disposed) return;
    t.loading = true;
    try {
    let cached = HOME_CACHE.get(t.id);
    if (!cached) {
      const pq = `?place=${encodeURIComponent(t.id)}`;
      const assetUrl = rel => isLocalServer ? `./assets/${rel}${pq}` : `./places/${t.id}/assets/${rel}`;
      const storyUrl = isLocalServer ? `./story.json${pq}` : `./places/${t.id}/story.json`;

      const GRID = t.hasPreview && t.previewGrid ? t.previewGrid : 96;
      const slabGeo = new THREE.PlaneGeometry(SLAB_SIZE, SLAB_SIZE, GRID - 1, GRID - 1);
      slabGeo.rotateX(-Math.PI / 2);
      let mapTex = null, maxElev = t.maxElev, lat = t.lat, lon = t.lon, cellValid = null;

      if (t.hasPreview) {
        const suffix = t.id === 'gunsuri-b2' ? '_b2_raw' : '';
        const [mapImg, demImg, maskImg] = await Promise.all([
          loadImg(assetUrl(`preview_map${suffix}.webp`)),
          loadImg(assetUrl(`preview_dem${suffix}.png`)).catch(() => null),
          loadImg(assetUrl('preview_mask.png')).catch(() => null),
        ]);
        if (disposed) return;
        mapTex = new THREE.Texture(mapImg);
        mapTex.colorSpace = THREE.SRGBColorSpace; mapTex.anisotropy = 8; mapTex.needsUpdate = true;

        if (demImg) {
          const dc = document.createElement('canvas'); dc.width = GRID; dc.height = GRID;
          const dctx = dc.getContext('2d', { willReadFrequently: true });
          dctx.drawImage(demImg, 0, 0, GRID, GRID);
          const data = dctx.getImageData(0, 0, GRID, GRID).data;
          const pos = slabGeo.attributes.position;
          for (let k = 0; k < GRID * GRID; k++) pos.setY(k, (data[k * 4] / 255) * maxElev);
        }
        if (maskImg) {
          const mc = document.createElement('canvas'); mc.width = GRID; mc.height = GRID;
          const mctx = mc.getContext('2d', { willReadFrequently: true });
          mctx.imageSmoothingEnabled = false;
          mctx.drawImage(maskImg, 0, 0, GRID, GRID);
          const md = mctx.getImageData(0, 0, GRID, GRID).data;
          const N = GRID - 1;
          cellValid = new Uint8Array(N * N);
          const kept = [];
          for (let j = 0; j < N; j++) {
            for (let i = 0; i < N; i++) {
              const c0 = md[(j * GRID + i) * 4] > 127;
              const c1 = md[(j * GRID + i + 1) * 4] > 127;
              const c2 = md[((j + 1) * GRID + i) * 4] > 127;
              const c3 = md[((j + 1) * GRID + i + 1) * 4] > 127;
              if (c0 && c1 && c2 && c3) {
                cellValid[j * N + i] = 1;
                const tl = j * GRID + i, tr = tl + 1, bl = (j + 1) * GRID + i, br = bl + 1;
                kept.push(tl, bl, tr, bl, br, tr);
              }
            }
          }
          slabGeo.setIndex(kept);
        }
        slabGeo.computeVertexNormals();
      } else {
        // Fallback for any place without pre-baked preview assets
        const [story, meta] = await Promise.all([
          fetch(storyUrl).then(r => r.json()),
          fetch(assetUrl('meta.json')).then(r => r.json()).catch(() => ({})),
        ]);
        lat = story.lat ?? meta.lat ?? lat; lon = story.lon ?? meta.lon ?? lon;
        const oldestFile = (story.historicalMaps || [])[0]?.file || 'layers/historical/usgs_modern_topo.webp';
        const mapImg = await loadImg(assetUrl(oldestFile));
        if (disposed) return;
        mapTex = new THREE.Texture(mapImg);
        mapTex.colorSpace = THREE.SRGBColorSpace; mapTex.anisotropy = 8; mapTex.needsUpdate = true;
      }

      const skirtGeo = buildSkirtGeo(slabGeo, GRID, Y_TABLE, EDGE_H, THREE, cellValid);
      cached = { slabGeo, skirtGeo, mapTex, maxElev, lat, lon };
      HOME_CACHE.set(t.id, cached);
    }

    if (disposed || t.loaded) return;
    t.maxElev = cached.maxElev;
    t.dropY = cached.maxElev + EDGE_H + 0.22;
    t.lat = cached.lat; t.lon = cached.lon;

    const topMat = track(new THREE.MeshStandardMaterial({ map: cached.mapTex, roughness: 0.88, transparent: true, opacity: 1.0 }));
    const topMesh = new THREE.Mesh(cached.slabGeo, topMat);
    topMesh.castShadow = true; topMesh.receiveShadow = true;
    topMesh.userData.tileIdx = t.idx;
    t.slabGroup.add(topMesh);

    const sideMat = track(new THREE.MeshStandardMaterial({ map: paperEdgeTex, roughness: 0.88, transparent: true, opacity: 1.0 }));
    const sideMesh = new THREE.Mesh(cached.skirtGeo, sideMat);
    sideMesh.castShadow = true; sideMesh.receiveShadow = true;
    sideMesh.userData.tileIdx = t.idx;
    t.slabGroup.add(sideMesh);

    t.topMat = topMat; t.sideMat = sideMat;
    t.loaded = true; t.loadedAt = introElapsed;
    allHitMeshes.push(topMesh, sideMesh);
    } catch (err) {
      console.warn(`[Home] preview load failed for ${t.id}:`, err);
    } finally {
      t.loading = false;
    }
  }

  // Subtle Left / Right Row Carets + Counter + Whisper-thin Grid Scroll Indicator
  const navOverlay = document.createElement('div');
  navOverlay.id = 'homeRowNav';
  navOverlay.innerHTML = `
    <style>
      .row-caret { position: absolute; top: 50%; transform: translateY(-50%); z-index: 28; width: 38px; height: 38px; border-radius: 50%; background: rgba(16,15,14,0.52); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border: 1px solid rgba(255,255,255,0.14); color: #F5F2EC; display: flex; align-items: center; justify-content: center; cursor: pointer; transition: opacity 0.18s, background 0.16s, transform 0.16s; padding: 0; }
      .row-caret:hover { background: rgba(16,15,14,0.82); color: #FFF; transform: translateY(-50%) scale(1.06); }
      .row-caret.left { left: 20px; }
      .row-caret.right { right: 20px; }
      .row-caret.off { opacity: 0.18; pointer-events: none; }
      .row-counter { position: absolute; bottom: max(18px, env(safe-area-inset-bottom)); left: 50%; transform: translateX(-50%); z-index: 28; font-family: 'GSM', monospace; font-size: 11px; letter-spacing: 0.18em; color: rgba(24,22,20,0.52); pointer-events: none; transition: opacity 0.18s; }
      .grid-scroll-track { position: absolute; top: 76px; bottom: 28px; right: 12px; width: 4px; border-radius: 99px; background: rgba(24,22,20,0.08); z-index: 26; pointer-events: none; opacity: 0; transition: opacity 0.2s; }
      .grid-scroll-track.show { opacity: 1; }
      .grid-scroll-thumb { position: absolute; left: 0; right: 0; border-radius: 99px; background: rgba(24,22,20,0.34); min-height: 28px; }
    </style>
    <button id="rowPrev" class="row-caret left" title="Previous location (←)">
      <svg class="ico" viewBox="0 0 24 24"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
    </button>
    <button id="rowNext" class="row-caret right" title="Next location (→)">
      <svg class="ico" viewBox="0 0 24 24"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
    </button>
    <div id="rowCounter" class="row-counter">01 / ${String(tiles.length).padStart(2, '0')}</div>
    <div id="gridScrollTrack" class="grid-scroll-track"><div id="gridScrollThumb" class="grid-scroll-thumb"></div></div>
  `;
  viewportEl.appendChild(navOverlay);

  const getBaseDist = () => {
    const aspect = Math.max(0.45, viewportEl.clientWidth / Math.max(1, viewportEl.clientHeight));
    return 29.5 * Math.max(1.0, 1.38 / aspect);
  };

  const camera = new THREE.PerspectiveCamera(33.5, viewportEl.clientWidth / viewportEl.clientHeight, 0.2, 420);

  function getGridMetrics(cols = activeGridCols) {
    const numRows = Math.max(1, Math.ceil(tiles.length / cols));
    const aspect = Math.max(0.45, viewportEl.clientWidth / Math.max(1, viewportEl.clientHeight));
    const fovV = camera.fov * Math.PI / 180;
    const fovH = 2 * Math.atan(Math.tan(fovV * 0.5) * aspect);
    const totalW = cols * GRID_STRIDE_X;
    const dist = Math.max(36.0, (totalW * 0.55) / Math.tan(fovH * 0.5));
    const visZ = 2 * dist * Math.tan(fovV * 0.5);
    const topEdge = -SLAB_SIZE * 0.5 - 3.4;
    const botEdge = (numRows - 1) * GRID_STRIDE_Z + SLAB_SIZE * 0.5 + 4.4;
    const spanZ = botEdge - topEdge;
    let minZ, maxZ;
    if (spanZ <= visZ) { minZ = maxZ = (topEdge + botEdge) * 0.5; }
    else { minZ = topEdge + visZ * 0.5; maxZ = botEdge - visZ * 0.5; }
    return { cols, numRows, dist, visZ, spanZ, minZ, maxZ };
  }

  let rowIdx = isReturn && returnPlaceId
    ? Math.max(0, tiles.findIndex(t => t.id === returnPlaceId))
    : (tiles.length === 3 ? 1 : 0);
  let hoveredIdx = -1;
  const BASE_ELEV = 68.0;
  // Symmetrical first-load intro (~3.2s) with leisurely 2.0s emergence through the grey floor; snappy ~0.95s on return!
  const INTRO_DUR = isReturn ? 0.95 : (viewMode === 'grid' ? 2.4 : 3.2);
  const RISE_DUR = isReturn ? 0.85 : 2.05;

  let gridScrollTgt = getGridMetrics().minZ;
  if (isReturn && viewMode === 'grid') {
    const gm = getGridMetrics();
    gridScrollTgt = clamp(getGridPos(rowIdx).z, gm.minZ, gm.maxZ);
  }

  const startTile = tiles[rowIdx] || tiles[0];
  const gm0 = getGridMetrics();
  const introStart = viewMode === 'grid'
    ? (isReturn
        ? { lx: startTile.gx, ly: 0.05, lz: startTile.gz, dist: 19.0, elev: 52.0, azim: 0.0 }
        : { lx: 0, ly: 0.0, lz: gridScrollTgt - 1.2, dist: gm0.dist * 1.12, elev: 89.4, azim: 0.0 })
    : (isReturn
        ? { lx: startTile.rowX, ly: 0.05, lz: 0.0, dist: 16.5, elev: 48.0, azim: 0.0 }
        : { lx: startTile.rowX + STRIDE_X * 1.45, ly: 0.08, lz: 1.8, dist: getBaseDist() * 1.92, elev: 54.0, azim: 0.0 });

  const cam = { ...introStart };
  const tgt = viewMode === 'grid'
    ? { lx: 0, ly: 0.0, lz: gridScrollTgt, dist: gm0.dist, elev: 89.4, azim: 0.0 }
    : { lx: startTile.rowX, ly: 0.08, lz: 0.45, dist: getBaseDist(), elev: BASE_ELEV, azim: 0.0 };

  let entering = false, enterT = 0, enterTile = null, keyVis = isReturn ? 1.0 : 0.0, userStepped = false;
  let introElapsed = 0, enterElapsed = 0;

  // Unified sink-and-emerge morph state for Row <-> Grid switching & Grid column-count resize (zero sideways sliding!)
  let morph = null; // { phase: 'sink'|'rise', t: 0, sinkDur, riseDur, onSwap }
  function startSinkRiseMorph(onSwap, sinkDur = 0.26, riseDur = 0.85) {
    if (entering || morph) return;
    userStepped = true;
    for (const t of tiles) {
      t.morphStartY = t.slabGroup.position.y;
      t.morphStartOp = t.sign.topMat.opacity;
      t.morphStartTxt = t.sign.textMat.opacity;
    }
    morph = { phase: 'sink', t: 0, sinkDur, riseDur, onSwap };
  }

  const keyPos = { x: startTile.gx, z: startTile.gz };
  keylineGroup.position.set(keyPos.x, Y_TABLE + 0.014, keyPos.z);
  haloMesh.position.set(keyPos.x, Y_TABLE + 0.008, keyPos.z);

  const homeRowBtn = document.getElementById('homeRowBtn');
  const homeGridBtn = document.getElementById('homeGridBtn');

  function syncModeChrome() {
    const isGrid = viewMode === 'grid';
    homeRowBtn?.classList.toggle('active', !isGrid);
    homeGridBtn?.classList.toggle('active', isGrid);
    const pBtn = document.getElementById('rowPrev');
    const nBtn = document.getElementById('rowNext');
    const cnt = document.getElementById('rowCounter');
    if (pBtn) pBtn.style.display = isGrid ? 'none' : 'flex';
    if (nBtn) nBtn.style.display = isGrid ? 'none' : 'flex';
    if (cnt) cnt.style.display = isGrid ? 'none' : 'block';
    if (pBtn) pBtn.classList.toggle('off', rowIdx <= 0);
    if (nBtn) nBtn.classList.toggle('off', rowIdx >= tiles.length - 1);
    if (cnt) cnt.textContent = `${String(rowIdx + 1).padStart(2, '0')} / ${String(tiles.length).padStart(2, '0')}`;
  }

  function snapTileLayout(mode, cols) {
    const isGrid = mode === 'grid';
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const gp = getGridPos(i, cols);
      t.gx = isGrid ? gp.x : t.rowX;
      t.gz = isGrid ? gp.z : t.rowZ;
      t.group.position.set(t.gx, 0, t.gz);
      t.sign.group.scale.setScalar(isGrid ? 1.46 : 1.0);
      t.sign.group.position.z = isGrid ? SLAB_SIZE * 0.5 + 1.48 : SLAB_SIZE * 0.5 + 1.05;
    }
  }

  function updateCameraTarget(snap = false) {
    if (entering) return;
    if (viewMode === 'grid') {
      const gm = getGridMetrics();
      gridScrollTgt = clamp(gridScrollTgt, gm.minZ, gm.maxZ);
      tgt.lx = 0; tgt.ly = 0.0; tgt.lz = gridScrollTgt;
      tgt.dist = gm.dist; tgt.elev = 89.4; tgt.azim = 0.0;
    } else {
      tgt.lx = tiles[rowIdx]?.rowX || 0;
      tgt.ly = 0.08; tgt.lz = 0.45;
      tgt.dist = getBaseDist(); tgt.elev = BASE_ELEV; tgt.azim = 0.0;
    }
    if (snap) Object.assign(cam, tgt);
  }

  function setHomeViewMode(nextMode) {
    if (entering || morph || nextMode === viewMode) return;
    try { localStorage.setItem(VIEW_KEY, nextMode); } catch {}
    if (paperAudio?.playHoverGlow) paperAudio.playHoverGlow(nextMode === 'grid' ? 1 : -1);
    startSinkRiseMorph(() => {
      viewMode = nextMode;
      hoveredIdx = -1;
      activeGridCols = getGridCols();
      snapTileLayout(viewMode, activeGridCols);
      if (viewMode === 'grid') {
        const gm = getGridMetrics();
        gridScrollTgt = clamp(getGridPos(rowIdx).z, gm.minZ, gm.maxZ);
      }
      syncModeChrome();
      updateCameraTarget(true);
      const sel = tiles[rowIdx];
      if (sel) { keyPos.x = sel.gx; keyPos.z = sel.gz; }
    }, 0.26, 0.85);
  }
  if (homeRowBtn) homeRowBtn.onclick = () => setHomeViewMode('row');
  if (homeGridBtn) homeGridBtn.onclick = () => setHomeViewMode('grid');
  syncModeChrome();

  function stepRow(delta) {
    if (entering || morph || !tiles.length || viewMode !== 'row') return;
    const next = clamp(rowIdx + delta, 0, tiles.length - 1);
    if (next === rowIdx) return;
    userStepped = true;
    rowIdx = next;
    syncModeChrome();
    updateCameraTarget();
    if (paperAudio?.playHoverGlow) paperAudio.playHoverGlow(delta);
  }

  function enterPlace(idx) {
    if (entering || morph || idx < 0 || !tiles[idx]) return;
    if (!tiles[idx].loaded || tiles[idx].riseP < 0.22) return;
    entering = true; enterT = 0; enterTile = tiles[idx]; rowIdx = idx; morph = null;
    for (const t of tiles) t.enterStartY = t.slabGroup.position.y;
    enterTile.enterSignScale = enterTile.sign.group.scale.x;
    enterTile.enterSignZ = enterTile.sign.group.position.z;
    navOverlay.style.opacity = '0'; navOverlay.style.pointerEvents = 'none';
    const ex = enterTile.group.position.x, ez = enterTile.group.position.z;
    tgt.lx = ex; tgt.lz = ez; tgt.ly = 0.05;
    tgt.dist = 16.453; tgt.elev = 48.0; tgt.azim = 0.0;
    if (paperAudio) {
      if (paperAudio.playPlaceCue) paperAudio.playPlaceCue(enterTile.lat, enterTile.lon, true);
      else paperAudio.playCaptionTyping(enterTile.title, idx);
    }
    if (onEnterPlace) {
      const getHandoffCam = () => {
        const s = 12.8 / SLAB_SIZE;
        return {
          lx: (cam.lx - ex) * s, lz: (cam.lz - ez) * s, ly: cam.ly * s,
          dist: cam.dist * s, elev: cam.elev, azim: cam.azim,
        };
      };
      onEnterPlace(enterTile.id, 660, getHandoffCam);
    } else {
      setTimeout(() => {
        const next = new URL(window.location.href);
        next.searchParams.set('place', enterTile.id);
        window.location.href = next.toString();
      }, 660);
    }
  }

  document.getElementById('rowPrev').addEventListener('click', e => { e.stopPropagation(); stepRow(-1); }, { signal });
  document.getElementById('rowNext').addEventListener('click', e => { e.stopPropagation(); stepRow(1); }, { signal });

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  canvas.style.cursor = 'default';
  canvas.style.touchAction = 'none';
  let lastTouchEndAt = 0;
  canvas.addEventListener('mousemove', e => {
    if (entering || morph) return;
    const r = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(allHitMeshes, false);
    canvas.style.cursor = hits.length ? 'pointer' : 'default';
    hoveredIdx = hits.length ? hits[0].object.userData.tileIdx : -1;
  }, { signal });
  canvas.addEventListener('mouseleave', () => {
    if (!entering) { canvas.style.cursor = 'default'; hoveredIdx = -1; }
  }, { signal });
  canvas.addEventListener('click', e => {
    if (entering || morph || performance.now() - lastTouchEndAt < 400) return;
    const r = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(allHitMeshes, false);
    if (hits.length) enterPlace(hits[0].object.userData.tileIdx);
  }, { signal });

  // Mobile / tablet touch navigation: Grid vertical drag-scroll, Row horizontal swipe, tap to open
  let homeTouch = null;
  canvas.addEventListener('touchstart', e => {
    if (entering || morph || e.touches.length !== 1) return;
    const t = e.touches[0];
    homeTouch = { startX: t.clientX, startY: t.clientY, moved: false, swiped: false, gridZ0: gridScrollTgt };
  }, { passive: true, signal });
  canvas.addEventListener('touchmove', e => {
    if (!homeTouch || entering || morph || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - homeTouch.startX, dy = t.clientY - homeTouch.startY;
    if (Math.hypot(dx, dy) > 8) homeTouch.moved = true;
    if (viewMode === 'grid') {
      e.preventDefault();
      userStepped = true;
      const gm = getGridMetrics();
      const worldPerPx = gm.visZ / Math.max(1, viewportEl.clientHeight);
      gridScrollTgt = clamp(homeTouch.gridZ0 - dy * worldPerPx * 1.15, gm.minZ, gm.maxZ);
      tgt.lz = gridScrollTgt;
    } else if (!homeTouch.swiped && Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy)) {
      e.preventDefault();
      homeTouch.swiped = true;
      stepRow(dx < 0 ? 1 : -1);
    }
  }, { passive: false, signal });
  canvas.addEventListener('touchend', e => {
    if (!homeTouch) return;
    const wasTap = !homeTouch.moved && !homeTouch.swiped;
    const sx = homeTouch.startX, sy = homeTouch.startY;
    homeTouch = null;
    lastTouchEndAt = performance.now();
    if (wasTap && !entering && !morph) {
      const r = canvas.getBoundingClientRect();
      pointer.x = ((sx - r.left) / r.width) * 2 - 1;
      pointer.y = -((sy - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(allHitMeshes, false);
      if (hits.length) enterPlace(hits[0].object.userData.tileIdx);
    }
  }, { passive: true, signal });

  let wheelLock = 0;
  canvas.addEventListener('wheel', e => {
    if (entering || morph) return;
    e.preventDefault();
    if (viewMode === 'grid') {
      userStepped = true;
      const gm = getGridMetrics();
      const worldPerPx = gm.visZ / Math.max(1, viewportEl.clientHeight);
      gridScrollTgt = clamp(gridScrollTgt + e.deltaY * worldPerPx * 1.15, gm.minZ, gm.maxZ);
      tgt.lz = gridScrollTgt;
      return;
    }
    const now = performance.now();
    if (now - wheelLock < 240) return;
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(d) > 12) { wheelLock = now; stepRow(d > 0 ? 1 : -1); }
  }, { passive: false, signal });

  window.addEventListener('keydown', e => {
    if (entering || morph) return;
    if (viewMode === 'grid') {
      const gm = getGridMetrics();
      if (e.key === 'ArrowDown' || e.key === 'PageDown') { e.preventDefault(); userStepped = true; gridScrollTgt = clamp(gridScrollTgt + GRID_STRIDE_Z, gm.minZ, gm.maxZ); tgt.lz = gridScrollTgt; }
      else if (e.key === 'ArrowUp' || e.key === 'PageUp') { e.preventDefault(); userStepped = true; gridScrollTgt = clamp(gridScrollTgt - GRID_STRIDE_Z, gm.minZ, gm.maxZ); tgt.lz = gridScrollTgt; }
      return;
    }
    if (e.key === 'ArrowRight') { e.preventDefault(); stepRow(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepRow(-1); }
    else if (e.key === 'Enter' || e.code === 'Space') { e.preventDefault(); enterPlace(rowIdx); }
  }, { signal });

  // Debounced resize: if Grid column count changes, do a snappy sink-and-re-rise instead of sliding sideways!
  let resizeTimer = null;
  const syncSize = () => {
    const w = Math.max(1, viewportEl.clientWidth), h = Math.max(1, viewportEl.clientHeight);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    const nextCols = getGridCols();
    if (viewMode === 'grid' && nextCols !== activeGridCols && !entering) {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (disposed || entering) return;
        const nc = getGridCols();
        if (nc === activeGridCols) return;
        startSinkRiseMorph(() => {
          activeGridCols = nc;
          snapTileLayout('grid', activeGridCols);
          updateCameraTarget(true);
        }, 0.20, 0.65);
      }, 120);
    } else {
      updateCameraTarget();
    }
  };
  const ro = new ResizeObserver(syncSize);
  ro.observe(viewportEl);
  syncSize();

  // Progressive background streaming: prioritize tiles closest to rowIdx first, then stream batches of 4.
  // Uses Promise.allSettled so a single slow/failed network request online NEVER stalls the rest of the gallery!
  const loadOrder = [...tiles].sort((a, b) => Math.abs(a.idx - rowIdx) - Math.abs(b.idx - rowIdx));
  (async () => {
    const firstBatch = loadOrder.slice(0, 8);
    await Promise.allSettled(firstBatch.map(hydrateTile));
    if (!disposed && paperAudio?.playHomeNote && !isReturn) paperAudio.playHomeNote();
    for (let k = 8; k < loadOrder.length; k += 4) {
      if (disposed) break;
      await Promise.allSettled(loadOrder.slice(k, k + 4).map(hydrateTile));
    }
  })();

  let rafId = 0, last = performance.now();
  const easeDrift = x => 1 - Math.pow(1 - clamp01(x), 3.0);
  const easeRise = x => 1 - Math.pow(1 - clamp01(x), 2.8);

  function animate(now) {
    rafId = requestAnimationFrame(animate);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    introElapsed += dt;

    const inIntro = !entering && !userStepped && !morph && introElapsed < INTRO_DUR;
    const introU = clamp01(introElapsed / INTRO_DUR);
    const isGrid = viewMode === 'grid';

    // Advance unified sink-and-emerge morph (Row <-> Grid or Grid column reflow)
    let morphPhase = null, morphP = 0;
    if (morph) {
      morph.t += dt;
      if (morph.phase === 'sink') {
        morphPhase = 'sink';
        morphP = clamp01(morph.t / morph.sinkDur);
        if (morphP >= 1.0) {
          morph.onSwap();
          morph.phase = 'rise';
          morph.t = 0;
          morphPhase = 'rise';
          morphP = 0.0;
        }
      } else {
        morphPhase = 'rise';
        morphP = clamp01(morph.t / morph.riseDur);
        if (morphP >= 1.0) {
          for (const t of tiles) { if (t.loaded) t.riseP = 1.0; }
          morph = null;
          morphPhase = null;
        }
      }
    }

    // 1. Viewport culling + vertical emergence through solid matte floor
    const cullX = isGrid ? 90 : (cam.dist * 1.45 + SLAB_SIZE * 2.5);
    const cullZ = isGrid ? (getGridMetrics().visZ * 0.72 + GRID_STRIDE_Z * 1.4) : 40;

    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      // Advance monotonic riseP even if culled, so scrolling mid-intro never pops slabs!
      if (!entering && !morphPhase && !t.isReturnTarget && t.loaded) {
        const baseStart = isReturn ? 0.04 : (0.06 + Math.min(i, 12) * 0.12);
        if (userStepped || introElapsed >= baseStart) {
          const dur = userStepped ? 0.55 : RISE_DUR;
          t.riseP = Math.min(1.0, t.riseP + dt / dur);
        }
      }
      const inView = entering
        ? (t === enterTile || (Math.abs(t.gx - cam.lx) < cullX && Math.abs(t.gz - cam.lz) < cullZ))
        : (Math.abs(t.gx - cam.lx) < cullX && Math.abs(t.gz - cam.lz) < cullZ);
      t.group.visible = inView;
      if (!inView) continue;
      if (!t.loaded && !t.loading) hydrateTile(t);

      if (!entering) {
        if (morphPhase === 'sink') {
          const s = easeRise(morphP);
          t.slabGroup.position.y = lerp(t.morphStartY, -t.dropY, s);
          t.sign.topMat.opacity = lerp(t.morphStartOp, 0, s);
          t.sign.edgeMat.opacity = lerp(t.morphStartOp, 0, s);
          t.sign.textMat.opacity = lerp(t.morphStartTxt, 0, s);
        } else if (morphPhase === 'rise') {
          const r = easeRise(morphP);
          t.slabGroup.position.y = lerp(-t.dropY, 0, r);
          t.sign.topMat.opacity = r;
          t.sign.edgeMat.opacity = r;
          t.sign.textMat.opacity = r;
        } else if (t.isReturnTarget) {
          t.slabGroup.position.y = 0;
          t.sign.topMat.opacity = 1.0; t.sign.edgeMat.opacity = 1.0; t.sign.textMat.opacity = 1.0;
        } else {
          const lift = easeRise(t.riseP);
          t.slabGroup.position.y = lerp(-t.dropY, 0, lift);
          t.sign.topMat.opacity = 1.0; t.sign.edgeMat.opacity = 1.0;
          t.sign.textMat.opacity = smoothstep(0.28, 0.92, t.riseP);
        }
        t.sign.group.visible = t.sign.topMat.opacity > 0.01;
      }
    }

    // 2. Symmetrical camera motion (no skewed tilt!)
    if (inIntro) {
      const u = easeDrift(introU);
      cam.lx = lerp(introStart.lx, tgt.lx, u);
      cam.ly = lerp(introStart.ly, tgt.ly, u);
      cam.lz = lerp(introStart.lz, tgt.lz, u);
      cam.dist = lerp(introStart.dist, tgt.dist, u);
      cam.elev = lerp(introStart.elev, tgt.elev, u);
      cam.azim = 0.0;
    } else {
      const damp = entering ? 6.4 : (isGrid ? 8.2 : 5.8);
      const k = 1 - Math.exp(-damp * dt);
      cam.lx = lerp(cam.lx, tgt.lx, k); cam.lz = lerp(cam.lz, tgt.lz, k); cam.ly = lerp(cam.ly, tgt.ly, k);
      cam.dist = lerp(cam.dist, tgt.dist, k); cam.elev = lerp(cam.elev, tgt.elev, k); cam.azim = lerp(cam.azim, tgt.azim, k);
    }

    // Keep floor centered beneath the camera so it stretches infinitely for 100+ places!
    floor.position.set(cam.lx, Y_TABLE, cam.lz);

    const shHalf = isGrid ? 42 : 30;
    if (sun.shadow.camera.right !== shHalf) {
      sun.shadow.camera.left = -shHalf; sun.shadow.camera.right = shHalf;
      sun.shadow.camera.top = shHalf; sun.shadow.camera.bottom = -shHalf;
      sun.shadow.camera.updateProjectionMatrix();
    }
    sun.position.set(cam.lx - 27.0, 15.2, cam.lz + 10.4);
    sunTarget.position.set(cam.lx, 0, cam.lz);

    // Grid scroll indicator
    const trackEl = document.getElementById('gridScrollTrack');
    const thumbEl = document.getElementById('gridScrollThumb');
    if (trackEl && thumbEl) {
      const gm = getGridMetrics();
      const scrollable = isGrid && !entering && !morph && (gm.maxZ - gm.minZ > 0.5);
      trackEl.classList.toggle('show', scrollable);
      if (scrollable) {
        const frac = clamp01((cam.lz - gm.minZ) / Math.max(1e-4, gm.maxZ - gm.minZ));
        const thumbPct = clamp((gm.visZ / Math.max(1, gm.spanZ)) * 100, 14, 75);
        thumbEl.style.height = `${thumbPct}%`;
        thumbEl.style.top = `${frac * (100 - thumbPct)}%`;
      }
    }

    if (!entering) {
      const showNav = !morph && (userStepped || isReturn || introU >= 0.72);
      navOverlay.style.opacity = showNav ? '1' : '0';
      navOverlay.style.pointerEvents = showNav ? '' : 'none';
    }
    const focusIdx = isGrid ? hoveredIdx : rowIdx;
    const sel = focusIdx >= 0 ? tiles[focusIdx] : null;
    const targetKeyVis = (entering || morph) ? 0.0 : (sel ? (userStepped || isReturn ? 1.0 : smoothstep(0.65, 0.96, introU)) : 0.0);
    keyVis = lerp(keyVis, targetKeyVis, 1 - Math.exp(-10.0 * dt));
    if (sel) {
      const kp = 1 - Math.exp(-12.0 * dt);
      keyPos.x = lerp(keyPos.x, sel.gx, kp);
      keyPos.z = lerp(keyPos.z, sel.gz, kp);
      keylineGroup.position.set(keyPos.x, Y_TABLE + 0.014, keyPos.z);
      haloMesh.position.set(keyPos.x, Y_TABLE + 0.008, keyPos.z);
      hoverSpot.position.set(keyPos.x - 1.5, 14.5, keyPos.z + 1.5);
      spotTarget.position.set(keyPos.x, 0, keyPos.z);
    }

    // 3. Entering a place: neighboring tiles smoothly sink straight back beneath the unbroken grey floor!
    if (entering) {
      enterElapsed += dt;
      enterT = Math.min(1, enterT + dt / 0.52);
      const fade = 1.0 - smoothstep(0, 1, enterT);
      const signFade = 1.0 - smoothstep(0, 0.16, enterElapsed);
      const recedeP = easeRise(smoothstep(0.0, 0.85, enterT));

      keyMat.opacity = 0.88 * fade * keyVis;
      keyGlowMat.opacity = 0.22 * fade * keyVis;
      keylineGroup.visible = keyMat.opacity > 0.005;
      haloMat.opacity = 0.45 * fade * keyVis;
      haloMesh.visible = haloMat.opacity > 0.005;
      hoverSpot.intensity = 34 * fade * keyVis;
      sun.intensity = lerp(BASE_SUN, 2.20, 1 - fade);
      fill.intensity = lerp(BASE_FILL, 0.72, 1 - fade);
      amb.intensity = lerp(BASE_AMB, 0.28, 1 - fade);

      const enterRiseP = easeRise(smoothstep(0.0, 0.35, enterT));
      const signNormP = easeRise(smoothstep(0.0, 0.78, enterT));
      for (const t of tiles) {
        if (t === enterTile) {
          t.slabGroup.position.y = lerp(t.enterStartY, 0, enterRiseP);
          // Persist the entered place's museum card seamlessly into Place mode (easing Grid scale -> Row scale!)
          t.sign.topMat.opacity = 1.0;
          t.sign.edgeMat.opacity = 1.0;
          t.sign.textMat.opacity = 1.0;
          t.sign.group.visible = true;
          t.sign.group.scale.setScalar(lerp(t.enterSignScale ?? 1.0, 1.0, signNormP));
          t.sign.group.position.z = lerp(t.enterSignZ ?? (SLAB_SIZE * 0.5 + 1.05), SLAB_SIZE * 0.5 + 1.05, signNormP);
        } else {
          t.sign.topMat.opacity = signFade;
          t.sign.edgeMat.opacity = signFade;
          t.sign.textMat.opacity = signFade;
          t.sign.group.visible = signFade > 0.005;
          t.slabGroup.position.y = lerp(t.enterStartY, -t.dropY, recedeP);
        }
      }
    } else {
      const roomDim = isGrid ? 1.0 : (1.0 - 0.18 * keyVis);
      sun.intensity = BASE_SUN * roomDim;
      fill.intensity = BASE_FILL * roomDim;
      amb.intensity = BASE_AMB * roomDim;
      hoverSpot.intensity = (isGrid ? 24 : 34) * keyVis;
      haloMat.opacity = (isGrid ? 0.30 : 0.45) * keyVis;
      haloMesh.visible = keyVis > 0.005;
      keyMat.opacity = 0.88 * keyVis;
      keyGlowMat.opacity = 0.22 * keyVis;
      keylineGroup.visible = keyVis > 0.005;
    }

    const eR = cam.elev * Math.PI / 180, aR = cam.azim * Math.PI / 180, hr = cam.dist * Math.cos(eR);
    camera.position.set(cam.lx + Math.sin(aR)*hr, cam.ly + cam.dist*Math.sin(eR), cam.lz + Math.cos(aR)*hr);
    camera.lookAt(cam.lx, cam.ly, cam.lz);
    renderer.render(scene, camera);
  }
  rafId = requestAnimationFrame(animate);

  return function cleanup() {
    disposed = true;
    clearTimeout(resizeTimer);
    cancelAnimationFrame(rafId);
    ac.abort();
    ro.disconnect();
    navOverlay.remove();
    if (homeRowBtn) homeRowBtn.onclick = null;
    if (homeGridBtn) homeGridBtn.onclick = null;
    for (const d of disposables) { try { d.dispose?.(); } catch {} }
    scene.clear();
  };
}
