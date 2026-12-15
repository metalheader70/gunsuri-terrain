// D9 annotations refer to the 1 m model. They never modify the terrain or analysis grids.
const COLORS = {H:'#23588c', C:'#ae4225', U:'#754381', F:'#00665c'};
const TYPES = {H:'구릉 추세 외삽', C:'R111 절단면', U:'A 상한 후광', F:'저지 실성토·급변'};
const KINDS = {plateau:'지지 상판',pin:'수직 표지',badge:'경고 표지'};
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const m = x => Number(x).toFixed(2) + ' m';
const keyMark = k => `<b class="d9-key" style="--ink:${COLORS[k]}">${esc(k)}</b>`;

export function mountD9(ctx) {
  const {THREE, scene, camera, canvas, viewportEl, slabMesh, signal, KM_TO_WORLD:km, data,
    elevMToWorldY:height, elevAtKm, getDistance, getDisplay, beforeSelect, focus} = ctx;
  if (data.stats.count!==28 || data.stats.samples!==812) throw new Error('D9 자료 수가 일치하지 않습니다.');
  const layer = document.getElementById('d9Layer');
  const card = document.getElementById('d9Card');
  const cardObserver=new ResizeObserver(()=>{
    if (card.hidden) viewportEl.style.removeProperty('--d9-bottom');
    else viewportEl.style.setProperty('--d9-bottom',Math.ceil(card.offsetTop+card.offsetHeight)+'px');
  });
  cardObserver.observe(card);
  const root = new THREE.Group();
  root.name = 'D9 11.0';
  root.visible = false;
  scene.add(root);
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('aria-hidden','true');
  layer.replaceChildren(svg);
  let enabled = false, chosen = null, dirty = true, frameKey = '';
  const markers = [], targets = [], resync = [];
  const ray = new THREE.Raycaster();
  const vector = new THREE.Vector3();
  const ruler = new THREE.Vector2();
  const lineMat = (color,opacity=1) => new THREE.LineBasicMaterial({
    color, depthWrite:false, transparent:true, opacity, toneMapped:false
  });
  const faceMat = (color,opacity) => new THREE.MeshBasicMaterial({
    color, side:THREE.DoubleSide, transparent:true, depthWrite:false,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1, opacity, toneMapped:false
  });
  // Every vertex uses X and Z in viewer km and either a measured elevation or a draped location.
  function geometry(vertices, indices=null) {
    const g = new THREE.BufferGeometry();
    const p = new THREE.BufferAttribute(new Float32Array(vertices.length * 3),3);
    g.setAttribute('position',p);
    if (indices) g.setIndex(indices);
    vertices.forEach(([x,z],i) => p.setXYZ(i,x*km,0,z*km));
    const update = () => {
      vertices.forEach(([x,z,h],i) => p.setY(i,h===null ? elevAtKm(x,z) + 0.003 : height(h)));
      p.needsUpdate=true;
      g.computeBoundingSphere();
    };
    resync.push(update);
    update();
    return g;
  }

  function add(marker,object,order,pick=false) {
    object.renderOrder=order;
    object.userData.id=marker.item.cyl_id;
    marker.group.add(object);
    if (pick) targets.push(object);
    return object;
  }

  function makePlateau(marker) {
    const {item,color} = marker;
    const {grid,outer,inner} = item.plateau;
    const {width:w,height:h,dxKm:dx,dzKm:dz,coverage} = grid;
    const vertices=[], outside=[], core=[];
    for (let r=0;r<=h;r++) {
      for (let c=0;c<=w;c++) {
        const i=r*(w+1)+c;
        vertices.push([grid.xKm+c*dx,grid.zKm+r*dz,grid.canonical_m[i]]);
        if (r===h || c===w || coverage[r][c]==='0') continue;
        const triangles = coverage[r][c]==='2' ? core : outside;
        triangles.push(i,i+1,i+w+1,i+w+1,i+1,i+w+2);
      }
    }
    const sheet = geometry(vertices,outside);
    const interior = new THREE.BufferGeometry();
    interior.setAttribute('position',sheet.attributes.position);
    interior.setIndex(core);
    resync.push(() => interior.computeBoundingSphere());
    add(marker,new THREE.Mesh(sheet,faceMat(color,.15)),6,true);
    const ink = faceMat(color,.6);
    ink.onBeforeCompile = shader => {
      shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        float t = mod(gl_FragCoord.x + gl_FragCoord.y, 7.0);
        diffuseColor.a *= 0.46 + 0.54 * (1.0 - smoothstep(1.0, 2.5, t));
      `);
    };
    add(marker,new THREE.Mesh(interior,ink),7,true);
    for (const [parts,isCore] of [[outer,false],[inner,true]]) {
      const segments=[],rim=[],rimIndices=[];
      // Walk the surveyed raster corners, including holes and disjoint islands.
      for (const part of parts) for (const ring of part.viewer) {
        for (let j=1;j<ring.length;j++) {
          const start=ring[j-1], end=ring[j];
          const c=Math.round((start[0]-grid.xKm)/dx), r=Math.round((start[1]-grid.zKm)/dz);
          const dc=Math.round((end[0]-start[0])/dx), dr=Math.round((end[1]-start[1])/dz);
          const steps=Math.max(Math.abs(dc),Math.abs(dr));
          for (let u=0;u<steps;u++) {
            const at=(r+Math.sign(dr)*u)*(w+1)+c+Math.sign(dc)*u;
            const next=at+Math.sign(dr)*(w+1)+Math.sign(dc);
            segments.push(vertices[at],vertices[next]);
            if (!isCore) {
              const first=rim.length;
              for (const index of [at,next]) {
                const [x,z] = vertices[index];
                rim.push(vertices[index],[x,z,grid.raw_m[index]]);
              }
              rimIndices.push(first,first+1,first+2,first+2,first+1,first+3);
            }
          }
        }
      }
      const outline=lineMat(color,isCore ? .98 : .86);
      outline.depthTest=false;
      add(marker,new THREE.LineSegments(geometry(segments),outline),8,true);
      if (rim.length) add(marker,new THREE.Mesh(geometry(rim,rimIndices),faceMat(color,.2)),6,true);
    }
  }

  function drawPin(marker) {
    const {xKm:x,zKm:z,raw_m:base,canonical_m:top}=marker.item;
    const stem = lineMat(marker.color);
    stem.depthTest=false;
    add(marker,new THREE.Line(geometry([[x,z,base],[x,z,top]]),stem),9,true);
    for (const [size,color] of [[7,'#fff9ed'],[4.5,marker.color]]) {
      const mat = new THREE.PointsMaterial({color,size,sizeAttenuation:false,transparent:true,
        depthTest:false,depthWrite:false,toneMapped:false});
      add(marker,new THREE.Points(geometry([[x,z,top]]),mat),size>5 ? 10:11,true);
    }
  }

  function drawBadge(marker) {
    const {xKm:x,zKm:z,pos_err_m:radius}=marker.item;
    const ring=[], fan=[[x,z,null]], indices=[];
    for (let j=0;j<=72;j++) {
      const a=j*Math.PI/36;
      const p=[x+radius*Math.cos(a)/1000,z+radius*Math.sin(a)/1000,null];
      ring.push(p);
      fan.push(p);
      if (j>0) indices.push(0,j,j+1);
    }
    const pen=lineMat(marker.color,.96);
    pen.depthTest=false;
    add(marker,new THREE.Line(geometry(ring),pen),8,true);
    add(marker,new THREE.Mesh(geometry(fan,indices),faceMat(marker.color,.09)),7,true);
  }

  function createMarker(item) {
    const id=item.cyl_id;
    const color=COLORS[item.cause_type];
    const group=new THREE.Group();
    group.name=id;
    root.add(group);
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='d9-marker '+item.render_kind;
    btn.dataset.d9Id=id;
    btn.dataset.cause=item.cause_type;
    btn.style.setProperty('--ink',color);
    btn.setAttribute('aria-label',`${id} · ${item.rid} · ${item.cause_name} · ${KINDS[item.render_kind]}`);
    btn.setAttribute('aria-pressed','false');
    btn.title=btn.getAttribute('aria-label')+(item.warning ? ' · '+item.warning : '');
    btn.innerHTML=`<b>${item.cause_type}</b><span>${id.slice(-2)}</span>`;
    btn.addEventListener('click',e => {
      e.stopPropagation();
      if (chosen===id) close();
      else select(id);
    },{signal});
    const leader=document.createElementNS(svg.namespaceURI,'path');
    leader.setAttribute('stroke',color);
    leader.setAttribute('fill','none');
    svg.appendChild(leader);
    layer.appendChild(btn);
    const marker={item,color,group,btn,leader};
    if (item.render_kind==='plateau') makePlateau(marker);
    else if (item.render_kind==='pin') drawPin(marker);
    else drawBadge(marker);
    const points = geometry(item.samples.map(s => [s.xKm,s.zKm,s.lower_bound_m]));
    const pointColor = item.samples.flatMap(s => new THREE.Color(s.cap_conflict ? '#b53122' : color).toArray());
    points.setAttribute('color',new THREE.Float32BufferAttribute(pointColor,3));
    const pointMat = new THREE.PointsMaterial({vertexColors:true,size:3.2,sizeAttenuation:false,
      transparent:true,depthWrite:false,depthTest:false,opacity:.98,toneMapped:false});
    pointMat.onBeforeCompile = shader => {
      shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        float d=distance(gl_PointCoord,vec2(0.5));
        if (d>0.5) discard;
        if (d>0.34) diffuseColor.rgb=vec3(1.0,0.94,0.80);
      `);
    };
    marker.samples=add(marker,new THREE.Points(points,pointMat),12);
    marker.samples.visible=false;
    markers.push(marker);
  }
  for (const item of data.items) createMarker(item);

  function legend() {
    return `<section id="d9Legend" class="leg-sec">
      <div class="leg-title">D9 하한 지지 표지 · 28곳</div>
      <div class="d9-key-grid">${Object.entries(TYPES).map(([k,title]) =>
        `<span>${keyMark(k)} ${title}</span>`).join('')}</div>
      <div class="d9-shapes"><span>▧ 상판 13</span><span>● 수직선 7</span><span>⚠ 경고 8</span></div>
      <div class="d9-guide">외곽 &gt;0.05 m · 빗금 &gt;1 m · 원은 위치 오차</div>
      <div class="d9-guide">${getDisplay()==='b2_raw' ? '표지를 누르면 기여 표본을 볼 수 있습니다.' : 'B-2 지지를 현재 화면에 겹쳐 표시합니다.'}</div>
    </section>`;
  }
  function cardBody(o) {
    const conflict=o.cap_conflict;
    const zoneGrade=o.pq_grade && `<span class="d9-grade">${esc(o.pq_grade)} · ${esc(o.pq_scope)}</span>`;
    const kindLabel = (o.render_kind==='badge' && o.cause_type==='C') ? '절단 경고' : KINDS[o.render_kind];
    const rows=[
      ['관측 하한',m(o.lower_bound_m)],['지면 상한',m(o.cap_m)],
      ['출처',esc(o.source_kind)],['표고 1σ',m(o.sigma_m)],
      ['위치 오차',m(o.pos_err_m)],['기여 표본',o.sample_count+'개'],
      ['지지 범위',o.px.toLocaleString()+' px'],['1 m 초과',o.px_gt1m.toLocaleString()+' px'],
    ];
    const note=o.pq_grade ? `<div class="d9-disc">
      ${o.warning ? `<strong>${esc(o.warning)}</strong>` : ''}
      <span>정점 오차 원 내 최고 ${m(o.disc_max_raw_m)} · 결손 ${m(o.disc_deficit_m)}</span>
      <span>${o.pq_scope==='부지' ? `R111 부지 25칸 중 18칸에 결손 · 정점 개별 ${esc(o.point_grade)}` :
        o.pq_grade==='P' ? '위치 오차를 고려해도 1σ보다 큰 결손이 남습니다.' :
        '위치 오차를 고려하면 남는 결손은 1σ 이내입니다.'}</span>
    </div>` : '';
    const routes = [o.route_6m && `6 m 경로 ${o.route_6m}개`, o.route_2m && `2 m 경로 ${o.route_2m}개`].filter(Boolean).join(' · ');
    return `<header class="d9-hdr">
        <div>${keyMark(o.cause_type)} <strong>${esc(o.cyl_id)}</strong> <span>${esc(o.rid)}</span>${zoneGrade || ''}</div>
        <button id="d9Close" class="icon-btn" aria-label="D9 카드 닫기" title="닫기 (Esc)">×</button>
      </header>
      <div class="d9-subtitle">${esc(kindLabel)} · ${esc(o.cause_name)} <small>원인 가설</small></div>
      <div class="d9-levels">
        <span>연속면<b>${m(o.raw_m)}</b></span>
        <span>11.0 정본<b>${m(o.canonical_m)}</b></span>
        <span>실제 지지<b>+${m(o.delta_m)}</b></span>
      </div>
      <div class="d9-status ${conflict?'warn':''}">${conflict ? `정점 하한이 상한보다 ${m(o.lower_bound_m-o.cap_m)} 높습니다.` : '정점 하한·상한 충돌 없음'}</div>
      ${note}
      <dl>${rows.map(([key,val]) => `<div><dt>${key}</dt><dd>${val}</dd></div>`).join('')}</dl>
      <div class="d9-meta">
        <span>${routes}${o.mixed_causes?' · 혼합 기여':''}</span>
        ${o.all_rids.length>1 ? `<span>조사 ${esc(o.all_rids.join(' · '))}</span>`:''}
        ${o.plateau ? `<span>정본 상판 ${o.plateau.height_min_m.toFixed(2)}~${m(o.plateau.height_max_m)}</span>`:''}
        <span>표본 점은 하한 표고 · 상한 충돌 ${o.cap_conflict_count}개</span>
        <span>EPSG:5186 · E ${o.E.toFixed(2)} · N ${o.N.toFixed(2)}</span>
        <span>정점 표본의 1 m 화소 · 실제 지지는 정본과 연속면의 차이</span>
        <details class="d9-native">
          <summary>같은 좌표의 10 cm 화소와 출처</summary>
          <span>연속면 ${m(o.raw_10cm_m)} · 정본 ${m(o.canonical_10cm_m)} · 차이 ${m(o.delta_10cm_m)}</span>
          <span class="d9-source"></span>
        </details>
      </div>
      <footer><button id="d9Prev">이전</button><button id="d9Focus">위치 확대</button><button id="d9Next">다음</button></footer>`;
  }
  function close() {
    chosen=null;
    card.hidden=true;
    card.replaceChildren();
    delete card.dataset.id;
    layer.classList.remove('has-selection');
    for (const marker of markers) marker.btn.setAttribute('aria-pressed','false');
    dirty=true;
  }
  function select(id, fly=false) {
    const i=markers.findIndex(m=>m.item.cyl_id===id);
    if (i<0 || !enabled) return;
    beforeSelect();
    chosen=id;
    const {item,color}=markers[i];
    card.dataset.id=id;
    card.dataset.kind=item.render_kind;
    card.style.setProperty('--ink',color);
    card.innerHTML=cardBody(item);
    card.querySelector('.d9-source').textContent=item.source_id+' · '+item.sample_id;
    card.hidden=false;
    card.querySelector('#d9Close').onclick=close;
    card.querySelector('#d9Focus').onclick=() => focus(item);
    const step=d=>select(markers[(i+d+markers.length)%markers.length].item.cyl_id,true);
    card.querySelector('#d9Prev').onclick=()=>step(-1);
    card.querySelector('#d9Next').onclick=()=>step(1);
    card.scrollTop=0;
    layer.classList.add('has-selection');
    for (const marker of markers) marker.btn.setAttribute('aria-pressed',String(marker.item.cyl_id===id));
    if (fly) focus(item);
    dirty=true;
  }

  let down=null;
  canvas.addEventListener('pointerdown', e=>{
    down=root.visible && e.button===0 && e.isPrimary ? [e.clientX,e.clientY] : null;
  },{signal});
  canvas.addEventListener('pointercancel',()=>{down=null;},{signal});
  canvas.addEventListener('pointerup',e=>{
    const start=down;
    down=null;
    if (!start || !root.visible || Math.hypot(e.clientX-start[0],e.clientY-start[1])>4) return;
    const rect=canvas.getBoundingClientRect();
    ruler.set(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
    ray.setFromCamera(ruler,camera);
    const span=getDistance()*Math.tan(camera.fov*Math.PI/360)*2/rect.height;
    ray.params.Line.threshold=span*3;
    ray.params.Points.threshold=span*4;
    const hit=ray.intersectObjects(targets,false)[0];
    if (hit) {
      const slabHit = slabMesh ? ray.intersectObject(slabMesh, false)[0] : null;
      if (!slabHit || hit.distance <= slabHit.distance + 0.08) select(hit.object.userData.id);
    }
  },{signal});

  // Reserve every visible panel and site label before assigning positions to the 28 controls.
  const blockers='.site-pill,#siteCard.open,#analysisPanel.open,#d9Card:not([hidden]),#deltaLegend.open,'+
    '#slicePanel.open,#phaseNotice:not([hidden]),#stageMorphPill,#probeReadout.show,.top-right,.top-left,'+
    '#horizonDock,#mapNavCtrl,.settings-pop.open,.city-menu.open,.about-pop.open';
  const offsets=[];
  for (let radius=0;radius<=196;radius+=7) {
    const count=Math.max(1,Math.round(Math.PI*radius/5));
    for (let t=0;t<count;t++) {
      const theta=(t%2===0 ? t/2 : -(t+1)/2)*Math.PI*2/count-Math.PI/2;
      offsets.push([Math.cos(theta)*radius,Math.sin(theta)*radius]);
    }
  }
  function frame(show) {
    const visible=enabled && show;
    if (root.visible!==visible) {
      root.visible=visible;
      layer.hidden=!visible;
      card.hidden=!visible || !chosen;
      dirty=true;
    }
    if (!visible) return;
    const vp=viewportEl.getBoundingClientRect();
    const w=vp.width,h=vp.height;
    const reserved=[];
    for (const el of viewportEl.querySelectorAll(blockers)) {
      const rect=el.getBoundingClientRect();
      if (!rect.width || !rect.height || getComputedStyle(el).visibility==='hidden') continue;
      reserved.push([rect.left-vp.left,rect.top-vp.top,rect.right-vp.left,rect.bottom-vp.top]);
    }
    const state=[w,h,...camera.matrixWorld.elements,...reserved.flat()].map(x=>x.toFixed(4)).join(',');
    if (state===frameKey && !dirty) return;
    frameKey=state;
    dirty=false;
    const closeUp=getDistance()<5;
    layer.classList.toggle('close-up',closeUp);
    const locations=[];
    for (const marker of markers) {
      const {item}=marker;
      const selected=chosen===item.cyl_id;
      marker.samples.visible=selected || (closeUp && !chosen);
      marker.samples.material.size=selected ? 5.5 : 3.5;
      const y=item.render_kind==='badge' ? elevAtKm(item.xKm,item.zKm) : height(item.canonical_m);
      vector.set(item.xKm*km,y,item.zKm*km).project(camera);
      const x=(vector.x+1)*w/2, yPx=(1-vector.y)*h/2;
      locations.push({marker,x,y:yPx,onScreen:Math.abs(vector.z)<=1 && x>=0 && x<=w && yPx>=0 && yPx<=h,selected});
    }
    let count=0;
    const occupied=reserved.slice();
    const collides=(x,y,hw,hh)=>occupied.some(([l,t,r,b])=>x+hw>l && x-hw<r && y+hh>t && y-hh<b);
    locations.sort((a,b)=>Number(b.selected)-Number(a.selected) || a.y-b.y || a.x-b.x);
    for (const p of locations) {
      const {item,btn,leader}=p.marker;
      const x0=p.x,y0=p.y;
      const wide=closeUp || p.selected;
      const hw=(wide ? 20 : 10)+(item.render_kind==='badge'?3:0), hh=10;
      let xy=null;
      if (p.onScreen) {
        for (const [dx,dy] of offsets) {
          const x=x0+dx,y=y0+dy;
          if (x<hw+6 || x>w-hw-6 || y<hh+7 || y>h-hh-7 || collides(x,y,hw+3,hh+3)) continue;
          if (Math.hypot(dx,dy)<(closeUp?32:12)) continue;
          xy=[x,y];
          break;
        }
      }
      btn.hidden=!xy;
      leader.style.display=xy?'':'none';
      if (!xy) continue;
      const [x,y]=xy;
      occupied.push([x-hw,y-hh,x+hw,y+hh]);
      btn.style.transform=`translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0) translate(-50%,-50%)`;
      leader.setAttribute('d',`M${x0.toFixed(2)} ${y0.toFixed(2)}L${x.toFixed(2)} ${y.toFixed(2)}`);
      leader.classList.toggle('active',p.selected);
      count++;
    }
    layer.dataset.visible=String(count);
    layer.dataset.samples=String(markers.reduce((s,a)=>s+(a.samples.visible?a.samples.geometry.attributes.position.count:0),0));
  }
  return {
    setEnabled(on) {
      enabled=Boolean(on);
      if (!enabled) {
        close();
        root.visible=false;
        layer.hidden=true;
        layer.dataset.visible=layer.dataset.samples='0';
      }
      dirty=true;
    },
    selected:()=>chosen,isCardOpen:()=>Boolean(chosen && !card.hidden),select,close,frame,legend,
    syncTerrain() { for (const sync of resync) sync(); dirty=true; },
    dispose() {
      cardObserver.disconnect();
      viewportEl.style.removeProperty('--d9-bottom');
      close();
      layer.replaceChildren();
      layer.hidden=true;
      scene.remove(root);
      root.traverse(o=>{o.geometry?.dispose(); o.material?.dispose();});
      root.clear();
    },
  };
}
