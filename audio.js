/**
 * Paper Terrain · Zero-Dependency Live Web Audio Engine (mirrors generate_audio.py 1:1).
 * - Uses identical SHA-256(lat, lon) -> (key signature, 4-chord diatonic progression, pentatonic chime scale).
 * - Explore Mode: NO background drone music; plays only the warm wooden/kalimba onset chime +
 *   per-word caption shimmer when clicking/stepping places or auto-touring.
 * - Video Studio: Live 5-voice analog-tape open drone bed (detuned oscillators -> tanh saturation ->
 *   820 Hz LPF -> stereo ping-pong tape delay -> 0.16 Hz breathing LFO) synced to Play/Pause/Scrub +
 *   wooden/kalimba caption chimes!
 */
const KEY_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const CHORD_INTERVALS = {
  I:   [0, 7, 12, 16, 19],
  I9:  [0, 7, 14, 16, 19],
  ii:  [2, 9, 14, 17, 21],
  iii: [4, 11, 16, 19, 23],
  IV:  [5, 12, 16, 19, 21],
  IV6: [5, 12, 14, 19, 24],
  V:   [7, 14, 19, 23, 26],
  vi:  [9, 16, 21, 24, 28],
};
const PROGRESSIONS = [
  ['IV -> I -> V -> vi',  ['IV',  'I',   'V',   'vi']],
  ['IV -> I -> vi -> V',  ['IV',  'I9',  'vi',  'V']],
  ['I -> IV -> vi -> V',  ['I',   'IV',  'vi',  'V']],
  ['I -> V -> vi -> IV',  ['I',   'V',   'vi',  'IV6']],
  ['vi -> IV -> I -> V',  ['vi',  'IV',  'I9',  'V']],
  ['IV -> V -> I -> vi',  ['IV',  'V',   'I',   'vi']],
  ['I -> iii -> IV -> I', ['I',   'iii', 'IV6', 'I9']],
  ['IV -> I -> ii -> V',  ['IV',  'I',   'ii',  'V']],
];

const CONTOURS = [
  [0, 1, 2, 3, 4], // ascending
  [0, 2, 3, 2, 1], // arch
  [4, 3, 2, 1, 0], // cascade
  [0, 2, 1, 3, 4], // skip-rise
  [2, 3, 1, 4, 2], // pendulum
  [2, 4, 3, 5, 4], // airy upper sparkle
];

async function musicIdentity(lat, lon) {
  const keyStr = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(keyStr));
  const bytes = new Uint8Array(buf);
  const rootSemi = bytes[0] % 12;
  const keyName = KEY_NAMES[rootSemi];
  let midiRoot = 48 + rootSemi;
  if (midiRoot >= 58) midiRoot -= 12;
  const rootHz = 440.0 * Math.pow(2, (midiRoot - 69) / 12);
  const [progLabel, syms] = PROGRESSIONS[bytes[1] % PROGRESSIONS.length];
  const voicings = syms.map(s => CHORD_INTERVALS[s].map(iv => rootHz * Math.pow(2, iv / 12)));
  const finalVoicing = CHORD_INTERVALS.I9.map(iv => rootHz * Math.pow(2, iv / 12));
  const pentSemis = [12, 14, 16, 19, 21, 24, 26, 28, 31];
  const scaleHz = pentSemis.map(s => rootHz * Math.pow(2, s / 12));
  const contour = CONTOURS[bytes[2] % CONTOURS.length];
  const motifOffset = bytes[3] % 4;
  const motifStride = 1 + (bytes[4] % 2);
  return { keyName, rootHz, progLabel, voicings, finalVoicing, scaleHz, contour, motifOffset, motifStride };
}

function makeTanhCurve(amount = 2.2) {
  const n = 512, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = Math.tanh(x * amount) * 0.52;
  }
  return curve;
}

let globalMuted = false;

export async function createPaperAudio(lat, lon) {
  const id = await musicIdentity(lat, lon);
  let ac = null, masterGain = null, sfxBus = null, droneBus = null, droneGain = null, breathLfo = null;
  let muted = globalMuted, disposed = false, dronePlaying = false, curChordIdx = -1, droneNodes = [], lastHoverAt = 0;

  // Silently unlock AudioContext on the very first user gesture so hover/ambient cues never queue while suspended!
  const unlockOnce = () => {
    if (disposed) return;
    ensureCtx();
    if (ac && ac.state === 'suspended') { try { ac.resume(); } catch {} }
    window.removeEventListener('pointerdown', unlockOnce, true);
    window.removeEventListener('keydown', unlockOnce, true);
  };
  window.addEventListener('pointerdown', unlockOnce, true);
  window.addEventListener('keydown', unlockOnce, true);

  function ensureCtx() {
    if (disposed) return null;
    if (ac) { if (ac.state === 'suspended' && !document.hidden) { try { ac.resume(); } catch {} } return ac; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ac = new AC(); } catch { return null; }
    const limiter = ac.createDynamicsCompressor();
    limiter.threshold.value = -4.0; limiter.knee.value = 8.0; limiter.ratio.value = 6.0;
    limiter.attack.value = 0.004; limiter.release.value = 0.12;
    masterGain = ac.createGain();
    masterGain.gain.value = muted ? 0.0 : 1.45;
    masterGain.connect(limiter);
    limiter.connect(ac.destination);

    // Foreground wooden/kalimba bus with warm, quiet ethereal stereo feedback halo (0.31s / 0.43s, 28% LPF feedback @ 9.5% wet)
    sfxBus = ac.createGain(); sfxBus.gain.value = 1.45;
    sfxBus.connect(masterGain);
    const sdL = ac.createDelay(1.0); sdL.delayTime.value = 0.31;
    const sdR = ac.createDelay(1.0); sdR.delayTime.value = 0.43;
    const sfxFbLpf = ac.createBiquadFilter(); sfxFbLpf.type = 'lowpass'; sfxFbLpf.frequency.value = 1100;
    const sfxFbL = ac.createGain(); sfxFbL.gain.value = 0.28;
    const sfxFbR = ac.createGain(); sfxFbR.gain.value = 0.28;
    const sg = ac.createGain(); sg.gain.value = 0.095;
    sfxBus.connect(sdL);
    sdL.connect(sfxFbL); sfxFbL.connect(sfxFbLpf); sfxFbLpf.connect(sdR);
    sdR.connect(sfxFbR); sfxFbR.connect(sdL);
    sdL.connect(sg); sdR.connect(sg);
    sg.connect(masterGain);

    // Analog-tape drone bus: tanh shaper -> 760 Hz LPF -> warm low-passed ping-pong feedback -> slow 0.085 Hz (~12s) swell LFO
    droneBus = ac.createGain(); droneBus.gain.value = 1.0;
    const shaper = ac.createWaveShaper(); shaper.curve = makeTanhCurve(2.2);
    const lpf = ac.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = 760; lpf.Q.value = 0.6;

    const dL = ac.createDelay(1.0); dL.delayTime.value = 0.41;
    const dR = ac.createDelay(1.0); dR.delayTime.value = 0.59;
    const fbLpf = ac.createBiquadFilter(); fbLpf.type = 'lowpass'; fbLpf.frequency.value = 620;
    const fbL = ac.createGain(); fbL.gain.value = 0.48;
    const fbR = ac.createGain(); fbR.gain.value = 0.48;
    const wetGain = ac.createGain(); wetGain.gain.value = 0.46;
    const dryGain = ac.createGain(); dryGain.gain.value = 0.54;

    droneGain = ac.createGain(); droneGain.gain.value = 0.0;
    // Very slow ~11.8s breathing swell (~8 dB organic ramp up & fall down)
    const breathGain = ac.createGain(); breathGain.gain.value = 0.68;
    breathLfo = ac.createOscillator(); breathLfo.frequency.value = 0.085;
    const lfoAmp = ac.createGain(); lfoAmp.gain.value = 0.30;
    breathLfo.connect(lfoAmp); lfoAmp.connect(breathGain.gain); breathLfo.start();

    droneBus.connect(shaper); shaper.connect(lpf);
    lpf.connect(dryGain); dryGain.connect(breathGain);
    lpf.connect(dL); dL.connect(fbL); fbL.connect(fbLpf); fbLpf.connect(dR); dR.connect(fbR); fbR.connect(dL);
    dL.connect(wetGain); dR.connect(wetGain); wetGain.connect(breathGain);
    breathGain.connect(droneGain); droneGain.connect(masterGain);
    return ac;
  }

  function playTonalNote(freq, delaySec = 0, amp = 0.14, durS = 0.24, panVal = 0) {
    if (muted || document.hidden) return;
    const ctx = ensureCtx(); if (!ctx) return;
    const fire = () => {
      if (muted || document.hidden || ctx.state !== 'running') return;
      const t0 = ctx.currentTime + delaySec;
      const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, panVal));
      p.connect(sfxBus);

      // Warm wooden/kalimba harmonic partials (0.76 f + 0.16 2f + 0.06 3f)
      const partials = [[1, 0.76, durS], [2, 0.16, durS * 0.55], [3, 0.06, durS * 0.30]];
      for (const [mult, w, pd] of partials) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq * mult, t0);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(amp * w, t0 + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + pd);
        osc.connect(g); g.connect(p);
        osc.start(t0); osc.stop(t0 + pd + 0.02);
      }
    };
    if (ctx.state === 'running') fire();
    // Never queue notes into a suspended AudioContext (prevents burst blasts on tab switch / unmute!)
  }

  function playCaptionTyping(text, idx = 0) {
    if (muted) return;
    // Deterministic (lat, lon)-seeded diatonic melodic contour for this town + caption index
    const baseDeg = (id.motifOffset + idx * id.motifStride) % 4;
    const onsetFreq = id.scaleHz[Math.min(id.scaleHz.length - 1, 2 + baseDeg)];
    playTonalNote(onsetFreq, 0.0, 0.22, 0.24, 0.0);
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    words.forEach((_, wi) => {
      const stepDeg = 3 + ((baseDeg + id.contour[wi % id.contour.length]) % (id.scaleHz.length - 3));
      const freq = id.scaleHz[Math.min(id.scaleHz.length - 1, stepDeg)];
      playTonalNote(freq, 0.085 + wi * 0.062, 0.072, 0.080, ((wi % 3) - 1) * 0.12);
    });
  }

  // Play a click/hover cue tuned to ANY town's exact (lat, lon) key signature!
  const placeIdCache = new Map();
  async function playPlaceCue(pLat, pLon, isEnter = false) {
    if (muted) return;
    const k = `${Number(pLat).toFixed(4)},${Number(pLon).toFixed(4)}`;
    let pId = placeIdCache.get(k);
    if (!pId) { pId = await musicIdentity(pLat, pLon); placeIdCache.set(k, pId); }
    if (isEnter) {
      // Warm tonic + fifth dyad in that town's exact key signature
      playTonalNote(pId.scaleHz[0], 0.0,  0.11, 0.26, -0.08);
      playTonalNote(pId.scaleHz[3], 0.06, 0.09, 0.28,  0.08);
    } else {
      playTonalNote(pId.scaleHz[2], 0.0, 0.075, 0.16, 0.0);
    }
  }

  function stopDroneVoices(fadeSec = 0.45, staggerUpper = false) {
    if (!ac) return;
    const now = ac.currentTime;
    const total = Math.max(1, droneNodes.length);
    droneNodes.forEach((n, idx) => {
      try {
        // Higher voices (larger idx) release earlier than lower bass notes for an organic orchestral tail
        const vFade = staggerUpper ? Math.max(0.55, fadeSec * (1.15 - (idx / total) * 0.65)) : fadeSec;
        n.gain.gain.cancelScheduledValues(now);
        n.gain.gain.setTargetAtTime(0.0001, now, vFade * 0.32);
        n.osc1.stop(now + vFade + 0.25);
        n.osc2.stop(now + vFade + 0.25);
        if (n.pLfo) n.pLfo.stop(now + vFade + 0.25);
      } catch {}
    });
    droneNodes = [];
  }

  function setDroneChord(freqs) {
    const ctx = ensureCtx(); if (!ctx) return;
    const now = ctx.currentTime;
    stopDroneVoices(0.9);
    const detuneCents = [-3.8, 2.6, -1.9, 3.6, -3.0];
    freqs.forEach((f, fi) => {
      const osc1 = ctx.createOscillator(), osc2 = ctx.createOscillator();
      osc1.type = 'sine'; osc2.type = 'sine';
      const det = Math.pow(2, detuneCents[fi % detuneCents.length] / 1200);
      osc1.frequency.setValueAtTime(f * det, now);
      osc2.frequency.setValueAtTime(f * det * 2.0, now);
      // Subtle slow organic tape-pitch drift (±2.2 cents, ultra-lightweight single LFO per voice)
      const pLfo = ctx.createOscillator(); pLfo.frequency.value = 0.09 + fi * 0.023;
      const pAmt = ctx.createGain(); pAmt.gain.value = 2.2;
      pLfo.connect(pAmt); pAmt.connect(osc1.detune); pAmt.connect(osc2.detune); pLfo.start(now);
      const g1 = ctx.createGain(); g1.gain.value = 0.86;
      const g2 = ctx.createGain(); g2.gain.value = 0.14;
      const vGain = ctx.createGain();
      const targetAmp = fi < 2 ? 0.082 : 0.058;
      vGain.gain.setValueAtTime(0.0001, now);
      vGain.gain.linearRampToValueAtTime(targetAmp, now + 1.2);
      const pan = ctx.createStereoPanner();
      pan.pan.value = (fi - (freqs.length - 1) * 0.5) * 0.22;
      osc1.connect(g1); g1.connect(vGain);
      osc2.connect(g2); g2.connect(vGain);
      vGain.connect(pan); pan.connect(droneBus);
      osc1.start(now); osc2.start(now);
      droneNodes.push({ osc1, osc2, pLfo, gain: vGain });
    });
  }

  let chordReleased = false;
  function syncDrone(playing, curT, dur) {
    if (!playing) {
      if (dronePlaying) {
        dronePlaying = false; curChordIdx = -1; chordReleased = false;
        if (ac && droneGain) droneGain.gain.setTargetAtTime(0.0, ac.currentTime, 0.18);
        stopDroneVoices(0.45);
      }
      return;
    }
    const ctx = ensureCtx(); if (!ctx) return;
    if (!dronePlaying) {
      dronePlaying = true;
      droneGain.gain.setTargetAtTime(0.46, ctx.currentTime, 0.25);
    }
    const droneEnd = Math.max(6.0, dur - 1.6);
    if (curT >= droneEnd) {
      droneGain.gain.setTargetAtTime(0.0, ctx.currentTime, 0.45);
      return;
    }
    const nSeg = Math.max(4, Math.round((droneEnd - 0.05) / 17.5));
    const segLen = (droneEnd - 0.05) / nSeg;
    const segIdx = Math.min(nSeg - 1, Math.max(0, Math.floor((curT / droneEnd) * nSeg)));
    const segRel = curT - (0.05 + segIdx * segLen);
    // Spacious ~2.8s breathing gap between chords with staggered upper-voice release
    if (segIdx !== curChordIdx) {
      if (segIdx > 0 && segRel < 1.65) return; // stay in quiet air until next chord blooms
      curChordIdx = segIdx; chordReleased = false;
      const freqs = segIdx < nSeg - 1 ? id.voicings[segIdx % id.voicings.length] : id.finalVoicing;
      setDroneChord(freqs);
    } else if (!chordReleased && segIdx < nSeg - 1 && segRel > Math.max(3.0, segLen - 2.15)) {
      chordReleased = true;
      stopDroneVoices(2.6, true);
    }
  }

  function setMuted(flag) {
    muted = Boolean(flag);
    globalMuted = muted;
    if (ac && masterGain) masterGain.gain.setTargetAtTime(muted ? 0.0 : 1.45, ac.currentTime, 0.05);
  }

  function playHomeNote() {
    if (muted) return;
    // Single calm, grounded C note when returning to the Home Gallery
    playTonalNote(523.25, 0.0, 0.085, 0.22, 0.0);
  }

  function playHoverGlow(dir = 1) {
    // Drop sounds completely if muted, hidden tab, or AudioContext isn't already running (prevents queued bursts!)
    if (muted || document.hidden || !ac || ac.state !== 'running') return;
    const nowMs = performance.now();
    if (nowMs - lastHoverAt < 90) return;
    lastHoverAt = nowMs;
    const now = ac.currentTime;
    // Soft-attack warm glowing open fifth bloom: right (+1) = C4+G4+D5, left (-1) = a fifth up (G4+D5+A5)!
    const mult = dir < 0 ? 1.5 : 1.0;
    const lpf = ac.createBiquadFilter();
    lpf.type = 'lowpass'; lpf.frequency.value = dir < 0 ? 1120 : 920;
    lpf.connect(sfxBus);
    const voices = [[261.63 * mult, 0.019], [392.00 * mult, 0.014], [587.33 * mult, 0.006]];
    for (const [freq, amp] of voices) {
      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.095);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
      osc.connect(g); g.connect(lpf);
      osc.start(now); osc.stop(now + 0.52);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('pointerdown', unlockOnce, true);
    window.removeEventListener('keydown', unlockOnce, true);
    try { stopDroneVoices(0.05, false); } catch {}
    try { breathLfo?.stop(); } catch {}
    breathLfo = null;
    if (ac) {
      const toClose = ac;
      ac = null;
      try { if (toClose.state !== 'closed') toClose.close(); } catch {}
    }
  }

  return {
    identity: id,
    playCaptionTyping,
    playPlaceCue,
    playHomeNote,
    playHoverGlow,
    syncDrone,
    setMuted,
    isMuted: () => muted,
    dispose,
  };
}

/**
 * Deterministic 48 kHz stereo offline soundtrack renderer via native OfflineAudioContext.
 * Renders the exact same analog-tape breathing drone + diatonic caption chimes as live playback
 * in ~0.4s for frame-exact in-browser WebCodecs MP4 export.
 */
export async function renderOfflineAudio(lat, lon, plan, sampleRate = 48000) {
  const id = await musicIdentity(lat, lon);
  const dur = Math.max(1.0, Number(plan?.duration || 60));
  const totalSamples = Math.ceil(dur * sampleRate);
  const ctx = new OfflineAudioContext(2, totalSamples, sampleRate);

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -4.0; limiter.knee.value = 8.0; limiter.ratio.value = 6.0;
  limiter.attack.value = 0.004; limiter.release.value = 0.12;
  const masterGain = ctx.createGain();
  masterGain.gain.value = 1.45;
  masterGain.connect(limiter);
  limiter.connect(ctx.destination);

  // Foreground wooden/kalimba bus + warm stereo halo
  const sfxBus = ctx.createGain(); sfxBus.gain.value = 1.45;
  sfxBus.connect(masterGain);
  const sdL = ctx.createDelay(1.0); sdL.delayTime.value = 0.31;
  const sdR = ctx.createDelay(1.0); sdR.delayTime.value = 0.43;
  const sfxFbLpf = ctx.createBiquadFilter(); sfxFbLpf.type = 'lowpass'; sfxFbLpf.frequency.value = 1100;
  const sfxFbL = ctx.createGain(); sfxFbL.gain.value = 0.28;
  const sfxFbR = ctx.createGain(); sfxFbR.gain.value = 0.28;
  const sg = ctx.createGain(); sg.gain.value = 0.095;
  sfxBus.connect(sdL);
  sdL.connect(sfxFbL); sfxFbL.connect(sfxFbLpf); sfxFbLpf.connect(sdR);
  sdR.connect(sfxFbR); sfxFbR.connect(sdL);
  sdL.connect(sg); sdR.connect(sg); sg.connect(masterGain);

  // Analog-tape drone bus
  const droneBus = ctx.createGain(); droneBus.gain.value = 1.0;
  const shaper = ctx.createWaveShaper(); shaper.curve = makeTanhCurve(2.2);
  const lpf = ctx.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = 760; lpf.Q.value = 0.6;
  const dL = ctx.createDelay(1.0); dL.delayTime.value = 0.41;
  const dR = ctx.createDelay(1.0); dR.delayTime.value = 0.59;
  const fbLpf = ctx.createBiquadFilter(); fbLpf.type = 'lowpass'; fbLpf.frequency.value = 620;
  const fbL = ctx.createGain(); fbL.gain.value = 0.48;
  const fbR = ctx.createGain(); fbR.gain.value = 0.48;
  const wetGain = ctx.createGain(); wetGain.gain.value = 0.46;
  const dryGain = ctx.createGain(); dryGain.gain.value = 0.54;

  const droneGain = ctx.createGain();
  droneGain.gain.setValueAtTime(0.0001, 0);
  droneGain.gain.linearRampToValueAtTime(0.46, Math.min(1.4, dur * 0.2));
  const droneEnd = Math.max(4.0, dur - 1.6);
  if (droneEnd < dur) {
    droneGain.gain.setValueAtTime(0.46, droneEnd);
    droneGain.gain.linearRampToValueAtTime(0.0001, Math.max(droneEnd + 0.1, dur - 0.15));
  }

  const breathGain = ctx.createGain(); breathGain.gain.value = 0.68;
  const lfo = ctx.createOscillator(); lfo.frequency.value = 0.085;
  const lfoAmp = ctx.createGain(); lfoAmp.gain.value = 0.30;
  lfo.connect(lfoAmp); lfoAmp.connect(breathGain.gain); lfo.start(0); lfo.stop(dur);

  droneBus.connect(shaper); shaper.connect(lpf);
  lpf.connect(dryGain); dryGain.connect(breathGain);
  lpf.connect(dL); dL.connect(fbL); fbL.connect(fbLpf); fbLpf.connect(dR); dR.connect(fbR); fbR.connect(dL);
  dL.connect(wetGain); dR.connect(wetGain); wetGain.connect(breathGain);
  breathGain.connect(droneGain); droneGain.connect(masterGain);

  // Schedule chord segments with spacious breathing gaps & staggered upper-voice releases
  const nSeg = Math.max(4, Math.round((droneEnd - 0.05) / 17.5));
  const segLen = (droneEnd - 0.05) / nSeg;
  const detuneCents = [-3.8, 2.6, -1.9, 3.6, -3.0];
  for (let segIdx = 0; segIdx < nSeg; segIdx++) {
    const segStart = 0.05 + segIdx * segLen + (segIdx > 0 ? 1.65 : 0);
    const segStop = segIdx < nSeg - 1 ? (0.05 + (segIdx + 1) * segLen - 0.5) : droneEnd;
    if (segStop <= segStart + 0.4) continue;
    const freqs = segIdx < nSeg - 1 ? id.voicings[segIdx % id.voicings.length] : id.finalVoicing;
    freqs.forEach((f, fi) => {
      const osc1 = ctx.createOscillator(), osc2 = ctx.createOscillator();
      osc1.type = 'sine'; osc2.type = 'sine';
      const det = Math.pow(2, detuneCents[fi % detuneCents.length] / 1200);
      osc1.frequency.setValueAtTime(f * det, segStart);
      osc2.frequency.setValueAtTime(f * det * 2.0, segStart);
      const pLfo = ctx.createOscillator(); pLfo.frequency.value = 0.09 + fi * 0.023;
      const pAmt = ctx.createGain(); pAmt.gain.value = 2.2;
      pLfo.connect(pAmt); pAmt.connect(osc1.detune); pAmt.connect(osc2.detune);
      const g1 = ctx.createGain(); g1.gain.value = 0.86;
      const g2 = ctx.createGain(); g2.gain.value = 0.14;
      const vGain = ctx.createGain();
      const targetAmp = fi < 2 ? 0.082 : 0.058;
      const vRel = Math.max(0.6, 2.4 * (1.15 - (fi / freqs.length) * 0.65));
      const holdEnd = Math.max(segStart + 1.25, segStop - vRel);
      vGain.gain.setValueAtTime(0.0001, segStart);
      vGain.gain.linearRampToValueAtTime(targetAmp, Math.min(holdEnd, segStart + 1.2));
      vGain.gain.setValueAtTime(targetAmp, holdEnd);
      vGain.gain.exponentialRampToValueAtTime(0.0001, Math.min(dur, segStop + 0.35));
      const pan = ctx.createStereoPanner();
      pan.pan.value = (fi - (freqs.length - 1) * 0.5) * 0.22;
      osc1.connect(g1); g1.connect(vGain);
      osc2.connect(g2); g2.connect(vGain);
      vGain.connect(pan); pan.connect(droneBus);
      const stopAt = Math.min(dur, segStop + 0.45);
      osc1.start(segStart); osc1.stop(stopAt);
      osc2.start(segStart); osc2.stop(stopAt);
      pLfo.start(segStart); pLfo.stop(stopAt);
    });
  }

  // Schedule deterministic diatonic wooden/kalimba caption chimes at exact event timestamps
  const scheduleNote = (freq, t0, amp, durS, panVal) => {
    if (t0 < 0 || t0 >= dur) return;
    const p = ctx.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, panVal));
    p.connect(sfxBus);
    const partials = [[1, 0.76, durS], [2, 0.16, durS * 0.55], [3, 0.06, durS * 0.30]];
    for (const [mult, w, pd] of partials) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq * mult, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(amp * w, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + pd);
      osc.connect(g); g.connect(p);
      osc.start(t0); osc.stop(Math.min(dur, t0 + pd + 0.02));
    }
  };

  (plan?.events || []).forEach((ev, idx) => {
    const tBase = Number(ev.tStart || 0);
    const baseDeg = (id.motifOffset + idx * id.motifStride) % 4;
    const onsetFreq = id.scaleHz[Math.min(id.scaleHz.length - 1, 2 + baseDeg)];
    scheduleNote(onsetFreq, tBase, 0.22, 0.24, 0.0);
    const words = String(ev.caption || '').trim().split(/\s+/).filter(Boolean);
    words.forEach((_, wi) => {
      const stepDeg = 3 + ((baseDeg + id.contour[wi % id.contour.length]) % (id.scaleHz.length - 3));
      const freq = id.scaleHz[Math.min(id.scaleHz.length - 1, stepDeg)];
      scheduleNote(freq, tBase + 0.085 + wi * 0.062, 0.072, 0.080, ((wi % 3) - 1) * 0.12);
    });
  });

  return await ctx.startRendering();
}
