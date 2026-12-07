/**
 * Paper Terrain — Deterministic Offline In-Browser MP4 Renderer (WebCodecs + OfflineAudioContext + mp4-muxer).
 * Produces frame-exact 30.000 fps H.264 MP4 + 48 kHz stereo AAC audio entirely inside the browser
 * with zero dropped frames, zero MediaRecorder jitter, and zero server dependencies.
 */
import { Muxer, ArrayBufferTarget } from './vendor/mp4-muxer.min.js';
import { renderOfflineAudio } from './audio.js';

export function isBrowserRenderSupported() {
  return typeof window !== 'undefined' && typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function';
}

async function pickH264Config(width, height, fps, bitrate) {
  const codecs = ['avc1.640033', 'avc1.64002a', 'avc1.4d0032', 'avc1.4d002a', 'avc1.42002a'];
  for (const codec of codecs) {
    const cfg = {
      codec, width, height, bitrate, framerate: fps,
      avc: { format: 'avc' },
      hardwareAcceleration: 'prefer-hardware',
    };
    try {
      const sup = await VideoEncoder.isConfigSupported(cfg);
      if (sup?.supported) return sup.config || cfg;
    } catch {}
  }
  // Fallback without hardware preference
  for (const codec of codecs) {
    const cfg = { codec, width, height, bitrate, framerate: fps, avc: { format: 'avc' } };
    try {
      const sup = await VideoEncoder.isConfigSupported(cfg);
      if (sup?.supported) return sup.config || cfg;
    } catch {}
  }
  throw new Error('H.264 VideoEncoder is not supported in this browser.');
}

export async function renderBrowserMp4({
  canvas, plan, lat, lon, width, height, fps = 30,
  beginExport, renderExactFrame, endExport, onProgress, signal,
}) {
  if (!isBrowserRenderSupported()) {
    throw new Error('In-browser MP4 export requires Chrome, Edge, or Safari (WebCodecs).');
  }
  const even = n => Math.max(2, Math.round(n / 2) * 2);
  const W = even(width), H = even(height);
  const dur = Math.max(1.0, Number(plan?.duration || 60));
  const totalFrames = Math.max(1, Math.round(dur * fps));
  const bitrate = Math.min(16_000_000, Math.max(6_000_000, Math.round(W * H * 5.2)));

  onProgress?.({ stage: 'audio', pct: 2, frame: 0, total: totalFrames, text: 'Synthesizing 48 kHz soundtrack…' });

  // 1. Check AAC AudioEncoder support & render 48 kHz stereo audio offline (~0.4s)
  let audioBuffer = null, hasAudio = false;
  if (typeof window.AudioEncoder === 'function' && typeof window.AudioData === 'function') {
    try {
      const aSup = await AudioEncoder.isConfigSupported({
        codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000,
      });
      if (aSup?.supported) {
        audioBuffer = await renderOfflineAudio(lat, lon, plan, 48000);
        hasAudio = true;
      }
    } catch {}
  }
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');

  // 2. Configure WebCodecs VideoEncoder + AudioEncoder + mp4-muxer
  const videoCfg = await pickH264Config(W, H, fps, bitrate);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    fastStart: 'in-memory',
    video: { codec: 'avc', width: W, height: H },
    ...(hasAudio ? { audio: { codec: 'aac', sampleRate: 48000, numberOfChannels: 2 } } : {}),
  });

  let encodeErr = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: e => { encodeErr = e; },
  });
  videoEncoder.configure(videoCfg);

  let audioEncoder = null;
  if (hasAudio && audioBuffer) {
    audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: e => { encodeErr = e; },
    });
    audioEncoder.configure({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 });
  }

  // 3. Step every frame deterministically (0 dropped frames!) + composite floating documentary timeline rail
  const compCanvas = document.createElement('canvas');
  compCanvas.width = W; compCanvas.height = H;
  const octx = compCanvas.getContext('2d');
  const S = Math.min(W, H) / 1080;
  const V_W = W / S, V_H = H / S;
  const clamp01 = x => Math.max(0, Math.min(1, x));
  const smoothstep = (e0, e1, x) => { const d = e1 - e0; const u = clamp01(Math.abs(d) < 1e-9 ? (x >= e0 ? 1 : 0) : (x - e0) / d); return u * u * (3 - 2 * u); };

  // Build smoothstep-eased, mathematically synced chronological year curve:
  // Every caption event holds steadily on its exact year while visible, and eases smoothly between stops!
  const parseYr = s => { const m = String(s || '').match(/\d{4}/); return m ? parseInt(m[0], 10) : null; };
  const mapEntries = (plan?.maps || []).filter(m => m.file && m.file !== '__plaster__').map(m => ({
    t: Number(m.t || 0),
    fadeDur: Number(m.fadeDur || 1.2),
    yr: m.file.includes('modern') ? 2026 : (parseYr(m.file) || 2026),
  })).sort((a, b) => a.yr - b.yr);
  const evList = (plan?.events || []).slice().sort((a, b) => (a.tStart || 0) - (b.tStart || 0));
  const firstMapYr = mapEntries.length ? mapEntries[0].yr : 1900;
  const firstEvYr = evList.map(ev => parseYr(ev.year)).find(y => y !== null) ?? null;
  const minY = (firstEvYr !== null) ? Math.min(firstMapYr, firstEvYr) : firstMapYr;
  const maxY = mapEntries.length ? mapEntries[mapEntries.length - 1].yr : 2026;

  // Anchor points: [t, year] — monotonic in both t and year, with hold segments during each caption!
  const rawAnchors = [{ t: 0, yr: minY, hold: false }];
  for (const ev of evList) {
    const ey = parseYr(ev.year);
    if (ey === null) continue;
    const clampedYr = Math.max(minY, Math.min(maxY, ey));
    const tS = Math.max(0.1, Number(ev.tStart || 0));
    const tE = Math.max(tS + 0.2, Number(ev.tEnd || tS + 2.5));
    rawAnchors.push({ t: tS, yr: clampedYr, hold: true });
    rawAnchors.push({ t: tE, yr: clampedYr, hold: true });
  }
  // Finish at maxY right as the modern map arrives (before the finale pull-back fades out the rail)
  const modernMap = mapEntries[mapEntries.length - 1];
  const tEndYr = modernMap && modernMap.t > 1 ? Math.min(dur - 5.2, modernMap.t + modernMap.fadeDur * 0.7) : Math.max(1, dur - 5.8);
  rawAnchors.push({ t: tEndYr, yr: maxY, hold: false });
  rawAnchors.push({ t: dur, yr: maxY, hold: false });

  // Enforce strict monotonicity in t and non-decreasing year
  rawAnchors.sort((a, b) => a.t - b.t);
  const yrKeys = [[0, minY]];
  for (const a of rawAnchors) {
    const [pt, py] = yrKeys[yrKeys.length - 1];
    if (a.t <= pt + 0.02) continue;
    yrKeys.push([a.t, Math.max(py, a.yr)]);
  }
  const sampleYear = t => {
    if (t <= yrKeys[0][0]) return yrKeys[0][1];
    for (let i = 0; i < yrKeys.length - 1; i++) {
      const [t0, y0] = yrKeys[i], [t1, y1] = yrKeys[i + 1];
      if (t >= t0 && t <= t1) {
        if (Math.abs(y1 - y0) < 1e-4) return y0;
        const u = smoothstep(t0, t1, t);
        return y0 + (y1 - y0) * u;
      }
    }
    return maxY;
  };

  // Dynamic piecewise broken-axis timeline:
  // Detects any huge empty gap (>= 55 yrs AND >= 30% of total span) between chronological stops
  // and compresses it into a crisp dashed break (~14% of rail width) so active decades get full breathing room!
  const stopYears = Array.from(new Set([
    minY,
    ...evList.map(ev => parseYr(ev.year)).filter(y => y !== null && y >= minY && y <= maxY),
    maxY,
  ])).sort((a, b) => a - b);

  const totalSpanY = Math.max(10, maxY - minY);
  const rawSegs = [];
  let segStart = minY;
  for (let i = 0; i < stopYears.length - 1; i++) {
    const yA = stopYears[i], yB = stopYears[i + 1];
    const gap = yB - yA;
    if (gap >= 55 && gap / totalSpanY >= 0.30) {
      // Close any preceding solid segment up to yA
      if (yA > segStart) rawSegs.push({ y0: segStart, y1: yA, dashed: false });
      // Snap resume of solid rail to the clean decade right before yB (if > yA + 15)
      const resumeY = Math.max(yA + 10, Math.min(yB, Math.floor(yB / 10) * 10));
      rawSegs.push({ y0: yA, y1: resumeY, dashed: true });
      segStart = resumeY;
    }
  }
  if (maxY > segStart || !rawSegs.length) rawSegs.push({ y0: segStart, y1: maxY, dashed: false });

  // Assign normalized horizontal fractions [u0, u1] across 0..1
  const dashedCount = rawSegs.filter(s => s.dashed).length;
  const dashedFracEach = dashedCount ? Math.min(0.15, 0.28 / dashedCount) : 0;
  const solidTotalY = rawSegs.filter(s => !s.dashed).reduce((acc, s) => acc + Math.max(1, s.y1 - s.y0), 0);
  const solidBudget = Math.max(0.4, 1.0 - dashedCount * dashedFracEach);
  let uCursor = 0;
  const railSegs = rawSegs.map(s => {
    const w = s.dashed ? dashedFracEach : solidBudget * (Math.max(1, s.y1 - s.y0) / Math.max(1, solidTotalY));
    const out = { ...s, u0: uCursor, u1: Math.min(1, uCursor + w) };
    uCursor = out.u1;
    return out;
  });
  if (railSegs.length) railSegs[railSegs.length - 1].u1 = 1.0;

  const uForYear = yr => {
    if (yr <= minY) return 0;
    if (yr >= maxY) return 1;
    for (const s of railSegs) {
      if (yr >= s.y0 && yr <= s.y1) {
        const f = clamp01((yr - s.y0) / Math.max(1e-5, s.y1 - s.y0));
        return s.u0 + f * (s.u1 - s.u0);
      }
    }
    return 1;
  };

  // Build clean decade ticks & white labels ONLY on solid segments (plus minY & maxY endpoints)
  const solidSpanY = Math.max(10, solidTotalY);
  const tickStep = solidSpanY > 180 ? 20 : 10;
  const labelStep = solidSpanY > 150 ? 30 : (solidSpanY > 85 ? 20 : 10);
  const tickYearsSet = new Set([minY, maxY]);
  const labeledYears = [minY];
  const minLabelDu = 0.085;
  for (const s of railSegs) {
    if (s.dashed) continue;
    const firstD = Math.ceil(s.y0 / tickStep) * tickStep;
    for (let y = firstD; y <= s.y1; y += tickStep) {
      tickYearsSet.add(y);
      if (y % labelStep === 0) {
        const u = uForYear(y);
        const lastU = uForYear(labeledYears[labeledYears.length - 1]);
        if (u - lastU >= minLabelDu && (1.0 - u) >= minLabelDu) {
          labeledYears.push(y);
        }
      }
    }
  }
  if (maxY !== minY) labeledYears.push(maxY);
  const allTicks = Array.from(tickYearsSet).sort((a, b) => a - b);
  const labeledSet = new Set(labeledYears);

  beginExport?.(W, H);
  try {
    const frameDurUs = Math.round(1_000_000 / fps);
    for (let f = 0; f < totalFrames; f++) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (encodeErr) throw encodeErr;

      // Throttle encoder queue to prevent memory growth
      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise(r => setTimeout(r, 4));
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      }

      const t = f / fps;
      renderExactFrame(t);

      // Composite WebGL frame + minimalist floating white keyline timeline + orange fill
      octx.setTransform(1, 0, 0, 1, 0, 0);
      octx.drawImage(canvas, 0, 0, W, H);
      octx.setTransform(S, 0, 0, S, 0, 0);

      const railIn = smoothstep(2.2, 2.9, t);
      const railOut = 1.0 - smoothstep(Math.max(3.5, dur - 6.0), Math.max(4.5, dur - 4.4), t);
      const railA = railIn * railOut;
      if (railA > 0.01) {
        const curYr = sampleYear(t);
        const isPortrait = V_H > V_W;
        const pScale = isPortrait ? 1.75 : 1.0;
        const gradH = isPortrait ? 230 : 142;
        const bgGrad = octx.createLinearGradient(0, V_H - gradH, 0, V_H);
        bgGrad.addColorStop(0.0, 'rgba(20,17,14,0)');
        bgGrad.addColorStop(0.55, `rgba(20,17,14,${(0.16 * railA).toFixed(3)})`);
        bgGrad.addColorStop(1.0, `rgba(20,17,14,${(0.42 * railA).toFixed(3)})`);
        octx.fillStyle = bgGrad;
        octx.fillRect(0, V_H - gradH, V_W, gradH);

        const yRail = V_H - (isPortrait ? 116 : 64);
        const marginX = isPortrait ? 64 : 88;
        const x0 = marginX, x1 = V_W - marginX;
        const xFor = yr => x0 + uForYear(yr) * (x1 - x0);
        const curX = xFor(curYr);

        // Draw floating white keyline: ALWAYS solid on the ends, with a crisp short centered 3-dash time-skip break inside compressed gaps!
        octx.lineCap = 'round';
        for (const s of railSegs) {
          const sx0 = x0 + s.u0 * (x1 - x0), sx1 = x0 + s.u1 * (x1 - x0);
          const drawSpan = (ax0, ax1, isDash) => {
            if (ax1 <= ax0 + 0.5) return;
            octx.save();
            if (isDash) octx.setLineDash([3.5 * pScale, 5.5 * pScale]);
            octx.strokeStyle = `rgba(255,255,255,${((isDash ? 0.36 : 0.40) * railA).toFixed(3)})`;
            octx.lineWidth = (isDash ? 1.5 : 1.8) * (isPortrait ? 1.45 : 1.0);
            octx.beginPath(); octx.moveTo(ax0, yRail); octx.lineTo(ax1, yRail); octx.stroke();
            if (curX > ax0 + 0.5) {
              const fx1 = Math.min(curX, ax1);
              octx.strokeStyle = `rgba(224,104,68,${(0.96 * railA).toFixed(3)})`;
              octx.lineWidth = (isDash ? 2.4 : 3.0) * (isPortrait ? 1.5 : 1.0);
              octx.beginPath(); octx.moveTo(ax0, yRail); octx.lineTo(fx1, yRail); octx.stroke();
            }
            octx.restore();
          };
          if (!s.dashed) {
            drawSpan(sx0, sx1, false);
          } else {
            // Solid lead-in -> small space -> crisp centered 3-dash skip -> small space -> solid lead-out!
            const mid = (sx0 + sx1) * 0.5;
            const halfSkip = Math.min(18 * pScale, Math.max(10 * pScale, (sx1 - sx0) * 0.17));
            const pad = 7 * (isPortrait ? 1.3 : 1.0);
            drawSpan(sx0, mid - halfSkip - pad, false);
            drawSpan(mid - halfSkip, mid + halfSkip, true);
            drawSpan(mid + halfSkip + pad, sx1, false);
          }
        }

        // Consistent decade tick marks (no event dots, no rectangular year buttons)
        for (const yr of allTicks) {
          const tx = xFor(yr);
          const isMajor = labeledSet.has(yr);
          const halfH = (isMajor ? 5.0 : 3.0) * (isPortrait ? 1.55 : 1.0);
          octx.strokeStyle = `rgba(255,255,255,${((isMajor ? 0.65 : 0.36) * railA).toFixed(3)})`;
          octx.lineWidth = (isMajor ? 1.2 : 0.95) * (isPortrait ? 1.45 : 1.0);
          octx.beginPath(); octx.moveTo(tx, yRail - halfH); octx.lineTo(tx, yRail + halfH); octx.stroke();
        }

        // Clean white text labels below the rail (including start year and most recent year at end)
        octx.font = `500 ${(12 * pScale).toFixed(1)}px GSM, monospace`;
        octx.textAlign = 'center';
        octx.textBaseline = 'top';
        octx.fillStyle = `rgba(255,255,255,${(0.92 * railA).toFixed(3)})`;
        for (const yr of labeledYears) {
          octx.fillText(String(yr), xFor(yr), yRail + (isPortrait ? 18 : 11));
        }

        // Bold glowing orange playhead dot (scaled 1.75x on portrait 9:16 for phone legibility)
        octx.fillStyle = `rgba(224,104,68,${(0.98 * railA).toFixed(3)})`;
        octx.beginPath(); octx.arc(curX, yRail, 7.5 * pScale, 0, Math.PI * 2); octx.fill();
        octx.fillStyle = `rgba(255,255,255,${(0.96 * railA).toFixed(3)})`;
        octx.beginPath(); octx.arc(curX, yRail, 2.6 * pScale, 0, Math.PI * 2); octx.fill();
      }

      // 1.0s fade-out at the end (follows 3.0s still hold on closing shot)
      const fadeOut = smoothstep(dur - 1.0, dur, t);
      if (fadeOut > 0.005) {
        octx.setTransform(1, 0, 0, 1, 0, 0);
        octx.fillStyle = `rgba(0,0,0,${fadeOut.toFixed(3)})`;
        octx.fillRect(0, 0, W, H);
      }

      const vf = new VideoFrame(compCanvas, {
        timestamp: Math.round((f * 1_000_000) / fps),
        duration: frameDurUs,
      });
      videoEncoder.encode(vf, { keyFrame: f % (fps * 2) === 0 });
      vf.close();

      if (f % 3 === 0 || f === totalFrames - 1) {
        const pct = Math.min(94, 4 + Math.round(((f + 1) / totalFrames) * 90));
        onProgress?.({ stage: 'rendering', pct, frame: f + 1, total: totalFrames, text: `Rendering ${pct}% (${f + 1}/${totalFrames})` });
        await new Promise(r => setTimeout(r, 0));
      }
    }

    onProgress?.({ stage: 'muxing', pct: 96, frame: totalFrames, total: totalFrames, text: 'Encoding audio & muxing MP4…' });
    await videoEncoder.flush();
    videoEncoder.close();

    // 4. Encode 48 kHz stereo planar float32 audio into AAC chunks
    if (audioEncoder && audioBuffer) {
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : ch0;
      const chunkFrames = 1024;
      const totalSamples = audioBuffer.length;
      for (let off = 0; off < totalSamples; off += chunkFrames) {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        const n = Math.min(chunkFrames, totalSamples - off);
        const buf = new Float32Array(n * 2);
        buf.set(ch0.subarray(off, off + n), 0);
        buf.set(ch1.subarray(off, off + n), n);
        const ad = new AudioData({
          format: 'f32-planar',
          sampleRate: 48000,
          numberOfFrames: n,
          numberOfChannels: 2,
          timestamp: Math.round((off * 1_000_000) / 48000),
          data: buf,
        });
        audioEncoder.encode(ad);
        ad.close();
      }
      await audioEncoder.flush();
      audioEncoder.close();
    }

    if (encodeErr) throw encodeErr;
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    onProgress?.({ stage: 'done', pct: 100, frame: totalFrames, total: totalFrames, text: 'Done' });
    return blob;
  } finally {
    try { if (videoEncoder.state !== 'closed') videoEncoder.close(); } catch {}
    try { if (audioEncoder && audioEncoder.state !== 'closed') audioEncoder.close(); } catch {}
    endExport?.();
  }
}
