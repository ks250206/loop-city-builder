/**
 * Loop City — procedural audio engine.
 *
 * Every sound is synthesised with the Web Audio API: no samples, no
 * dependencies. The module is safe to import during SSR or in Node (tests,
 * autoplay scripts): nothing touches `window` until `unlock()` is called, and
 * every method degrades to a no-op when Web Audio is unavailable, while the
 * preference getters/setters keep working.
 *
 * Signal flow:
 *
 *   sfx voices ─┬────────────► sfxBus ─┐
 *               └► reverb ───► sfxBus  ├► master ─► soft clip ─► out
 *   ambient session ────────► ambientBus ┘
 */

export type SoundEffectId =
  | "cardHover"
  | "cardSelect"
  | "cardPlay"
  | "buildPlace"
  | "roadPlace"
  | "demolish"
  | "policyEnact"
  | "turnAdvance"
  | "coinGain"
  | "exportShip"
  | "warningAlert"
  | "electionStart"
  | "electionWin"
  | "electionLose"
  | "buttonClick"
  | "errorBuzz";

export type AmbientMood = "calm" | "industrial" | "tension" | "celebration";

export interface SoundEngine {
  /** Creates/resumes the AudioContext. Call from a user gesture (pointerdown, keydown…). */
  unlock(): void;
  /** True once an AudioContext exists and is running. */
  isUnlocked(): boolean;
  playSfx(id: SoundEffectId): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  setSfxVolume(v: number): void;
  getSfxVolume(): number;
  setAmbientEnabled(enabled: boolean): void;
  isAmbientEnabled(): boolean;
  setAmbientVolume(v: number): void;
  getAmbientVolume(): number;
  setAmbientMood(mood: AmbientMood): void;
  getAmbientMood(): AmbientMood;
  /** Notifies on any preference/state change. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

// ---------------------------------------------------------------------------
// Preferences
// ---------------------------------------------------------------------------

const PREFS_KEY = "loop-city:audio-prefs";

interface AudioPrefs {
  muted: boolean;
  sfxVolume: number;
  ambientEnabled: boolean;
  ambientVolume: number;
}

const DEFAULT_PREFS: AudioPrefs = {
  muted: false,
  sfxVolume: 0.8,
  ambientEnabled: false,
  ambientVolume: 0.5,
};

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function loadPrefs(): AudioPrefs {
  const prefs: AudioPrefs = { ...DEFAULT_PREFS };
  if (typeof window === "undefined") return prefs;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return prefs;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return prefs;
    const d = data as Record<string, unknown>;
    if (typeof d.muted === "boolean") prefs.muted = d.muted;
    if (typeof d.ambientEnabled === "boolean") prefs.ambientEnabled = d.ambientEnabled;
    if (typeof d.sfxVolume === "number" && Number.isFinite(d.sfxVolume)) {
      prefs.sfxVolume = clamp01(d.sfxVolume);
    }
    if (typeof d.ambientVolume === "number" && Number.isFinite(d.ambientVolume)) {
      prefs.ambientVolume = clamp01(d.ambientVolume);
    }
  } catch {
    // Storage blocked or corrupt JSON: fall back to defaults.
  }
  return prefs;
}

function savePrefs(prefs: AudioPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Private mode / quota: preferences simply don't persist.
  }
}

// ---------------------------------------------------------------------------
// Synthesis primitives
// ---------------------------------------------------------------------------

/** Where a voice plays: an SFX group or the ambient session. */
interface Sink {
  readonly ctx: AudioContext;
  readonly input: AudioNode;
  readonly noise: AudioBuffer;
  /** Called for every started source so the owner can time/clean up the patch. */
  track(src: AudioScheduledSourceNode, endTime: number): void;
}

interface EnvOpts {
  /** Absolute start time (AudioContext clock). */
  t: number;
  dur: number;
  gain: number;
  attack?: number;
  /** `perc` decays exponentially from the peak; `pad` holds then releases. */
  env?: "perc" | "pad";
  release?: number;
  /** `perc` only: level reached at `dur`, as a fraction of the peak. */
  floor?: number;
}

interface ToneOpts extends EnvOpts {
  freq: number;
  type?: OscillatorType;
  freqEnd?: number;
  /** Seconds the pitch glide takes (defaults to `dur`). */
  glide?: number;
  detune?: number;
  pan?: number;
  lowpass?: number;
}

interface NoiseOpts extends EnvOpts {
  filter: BiquadFilterType;
  freq: number;
  freqEnd?: number;
  q?: number;
  pan?: number;
}

interface FmOpts extends EnvOpts {
  freq: number;
  /** Modulator frequency as a multiple of the carrier. */
  ratio: number;
  /** Modulation index at the attack, decaying to `indexEnd`. */
  index: number;
  indexEnd?: number;
  indexDecay?: number;
  detune?: number;
  pan?: number;
}

/** MIDI note number → Hz. */
const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Random factor in [1 - amount, 1 + amount] so repeated sounds never feel stamped. */
const jitter = (amount: number): number => 1 + (Math.random() * 2 - 1) * amount;

/**
 * Writes a click-free amplitude envelope and returns the time at which the
 * source can be stopped.
 */
function shapeEnvelope(p: AudioParam, o: EnvOpts): number {
  const peak = Math.max(o.gain, 1e-4);
  const attack = Math.min(o.attack ?? 0.004, o.dur * 0.5);
  p.setValueAtTime(0, o.t);
  p.linearRampToValueAtTime(peak, o.t + attack);
  if (o.env === "pad") {
    const release = Math.min(o.release ?? o.dur * 0.4, o.dur - attack);
    const tau = Math.max(release / 4, 0.005);
    const releaseStart = o.t + o.dur - release;
    p.setTargetAtTime(0, releaseStart, tau);
    return releaseStart + tau * 7;
  }
  p.exponentialRampToValueAtTime(peak * (o.floor ?? 0.001), o.t + o.dur);
  p.linearRampToValueAtTime(0, o.t + o.dur + 0.03);
  return o.t + o.dur + 0.04;
}

interface LaunchOpts {
  pan?: number;
  /** Extra sources (modulators, layered oscillators) started/stopped with the primary. */
  companions?: AudioScheduledSourceNode[];
  /** Extra nodes to disconnect when the voice ends. */
  extra?: AudioNode[];
}

/**
 * Wires `primary → chain… → (panner) → sink`, starts everything at `t`, stops
 * at `end` and disconnects the whole voice once it has finished.
 */
function launch(
  s: Sink,
  primary: AudioScheduledSourceNode,
  chain: AudioNode[],
  t: number,
  end: number,
  opts: LaunchOpts = {},
): void {
  const nodes: AudioNode[] = [primary, ...chain, ...(opts.extra ?? [])];
  let tail: AudioNode = primary;
  for (const node of chain) {
    tail.connect(node);
    tail = node;
  }
  if (opts.pan && typeof s.ctx.createStereoPanner === "function") {
    const panner = s.ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, opts.pan));
    tail.connect(panner);
    tail = panner;
    nodes.push(panner);
  }
  tail.connect(s.input);

  const sources = [primary, ...(opts.companions ?? [])];
  nodes.push(...(opts.companions ?? []));
  primary.addEventListener(
    "ended",
    () => {
      for (const node of nodes) {
        try {
          node.disconnect();
        } catch {
          // Already disconnected.
        }
      }
    },
    { once: true },
  );
  for (const src of sources) {
    if (src instanceof AudioBufferSourceNode) {
      // Random offset into the looping noise buffer so bursts never repeat.
      src.start(t, Math.random() * (src.buffer?.duration ?? 0) * 0.9);
    } else {
      src.start(t);
    }
    src.stop(end);
    s.track(src, end);
  }
}

function tone(s: Sink, o: ToneOpts): void {
  const { ctx } = s;
  const osc = ctx.createOscillator();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.freq, o.t);
  if (o.freqEnd !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.freqEnd), o.t + (o.glide ?? o.dur));
  }
  if (o.detune) osc.detune.value = o.detune;
  const chain: AudioNode[] = [];
  if (o.lowpass !== undefined) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = o.lowpass;
    filter.Q.value = 0.5;
    chain.push(filter);
  }
  const amp = ctx.createGain();
  const end = shapeEnvelope(amp.gain, o);
  chain.push(amp);
  launch(s, osc, chain, o.t, end, { pan: o.pan });
}

function noise(s: Sink, o: NoiseOpts): void {
  const { ctx } = s;
  const src = ctx.createBufferSource();
  src.buffer = s.noise;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = o.filter;
  filter.frequency.setValueAtTime(o.freq, o.t);
  if (o.freqEnd !== undefined) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(20, o.freqEnd), o.t + o.dur);
  }
  filter.Q.value = o.q ?? 0.7;
  const amp = ctx.createGain();
  const end = shapeEnvelope(amp.gain, o);
  launch(s, src, [filter, amp], o.t, end, { pan: o.pan });
}

/** Two-operator FM voice: the basis of the bells, marimba and electric piano. */
function fm(s: Sink, o: FmOpts): void {
  const { ctx } = s;
  const carrier = ctx.createOscillator();
  carrier.frequency.value = o.freq;
  if (o.detune) carrier.detune.value = o.detune;
  const modulator = ctx.createOscillator();
  const modHz = o.freq * o.ratio;
  modulator.frequency.value = modHz;
  const depth = ctx.createGain();
  depth.gain.setValueAtTime(Math.max(o.index * modHz, 0.001), o.t);
  depth.gain.exponentialRampToValueAtTime(
    Math.max((o.indexEnd ?? 0.01) * modHz, 0.001),
    o.t + (o.indexDecay ?? o.dur * 0.5),
  );
  modulator.connect(depth);
  depth.connect(carrier.frequency);
  const amp = ctx.createGain();
  const end = shapeEnvelope(amp.gain, o);
  launch(s, carrier, [amp], o.t, end, { pan: o.pan, companions: [modulator], extra: [depth] });
}

// --- Instruments -----------------------------------------------------------

/** Soft metallic chime; the index is scaled down with pitch so high notes stay sweet. */
function bell(s: Sink, t: number, freq: number, dur: number, gain: number, pan = 0): void {
  const index = 0.85 * Math.min(1, Math.sqrt(700 / freq));
  fm(s, {
    t,
    freq,
    ratio: 3.5,
    index,
    indexEnd: 0.04,
    indexDecay: dur * 0.55,
    dur,
    gain,
    attack: 0.002,
    pan,
  });
  tone(s, { t, freq: freq * 2.76, dur: dur * 0.3, gain: gain * 0.1, attack: 0.002, pan });
}

/** Mellow wooden bar: a bright FM transient that collapses into a pure tone. */
function marimba(s: Sink, t: number, freq: number, gain: number, pan = 0): void {
  fm(s, {
    t,
    freq,
    ratio: 4,
    index: 1.3,
    indexEnd: 0.01,
    indexDecay: 0.05,
    dur: 0.42,
    gain,
    attack: 0.002,
    pan,
  });
}

/** Dry tactile click, like a wooden game piece set on a table. */
function woodClick(s: Sink, t: number, gain: number, pitch = 1): void {
  noise(s, {
    t,
    dur: 0.022,
    gain: gain * 0.7,
    attack: 0.001,
    filter: "bandpass",
    freq: 2600 * pitch,
    q: 1.4,
  });
  tone(s, { t, freq: 980 * pitch, freqEnd: 610 * pitch, dur: 0.05, gain, attack: 0.001 });
}

/** Rounded low impact with a little body noise so it still reads on small speakers. */
function thump(s: Sink, t: number, freq: number, gain: number, dur = 0.24): void {
  tone(s, { t, freq: freq * 2.3, freqEnd: freq, glide: 0.07, dur, gain, attack: 0.003 });
  noise(s, { t, dur: 0.05, gain: gain * 0.3, attack: 0.002, filter: "lowpass", freq: 380 });
}

/** Warm brass: two detuned saws through a low-pass that "blooms" open on the attack. */
function brass(s: Sink, t: number, freq: number, dur: number, gain: number, pan = 0): void {
  const { ctx } = s;
  const a = ctx.createOscillator();
  const b = ctx.createOscillator();
  a.type = "sawtooth";
  b.type = "sawtooth";
  a.frequency.value = freq;
  b.frequency.value = freq;
  a.detune.value = -6;
  b.detune.value = 7;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = 0.8;
  const open = Math.min(freq * 4.5, 2600);
  filter.frequency.setValueAtTime(Math.min(freq * 1.5, open), t);
  filter.frequency.linearRampToValueAtTime(open, t + 0.07);
  filter.frequency.setTargetAtTime(Math.min(freq * 2.4, open), t + 0.07, dur * 0.35);
  b.connect(filter);
  const amp = ctx.createGain();
  const end = shapeEnvelope(amp.gain, {
    t,
    dur,
    gain: gain * 0.5,
    attack: 0.045,
    env: "pad",
    release: Math.min(0.35, dur * 0.5),
  });
  launch(s, a, [filter, amp], t, end, { pan, companions: [b] });
}

/**
 * Rhodes-like electric piano: 1:1 FM whose "bark" fades into a near-sine,
 * doubled by a slightly detuned twin for chorus and a short tine ping.
 */
function rhodes(
  s: Sink,
  t: number,
  freq: number,
  dur: number,
  gain: number,
  pan = 0,
  bright = 1,
): void {
  const index = bright * Math.min(1.15, 330 / freq + 0.25);
  const base = {
    t,
    freq,
    ratio: 1,
    indexEnd: index * 0.12,
    indexDecay: 0.45,
    dur,
    attack: 0.008,
    floor: 0.02,
  };
  fm(s, { ...base, index, gain: gain * 0.62, pan: pan - 0.12, detune: -3 });
  fm(s, { ...base, index: index * 0.8, gain: gain * 0.38, pan: pan + 0.12, detune: 4 });
  if (freq * 4 < 4200) {
    tone(s, { t, freq: freq * 4, dur: 0.14, gain: gain * 0.05 * bright, attack: 0.002, pan });
  }
}

// ---------------------------------------------------------------------------
// Sound effect recipes
// ---------------------------------------------------------------------------

interface SfxRecipe {
  /** Reverb send amount (0..1). */
  wet: number;
  /** Minimum seconds between retriggers, so rapid events never stack up. */
  gap: number;
  play(s: Sink, t: number): void;
}

const SFX: Record<SoundEffectId, SfxRecipe> = {
  // Barely-there paper brush with a faint high tick.
  cardHover: {
    wet: 0.04,
    gap: 0.045,
    play(s, t) {
      const p = jitter(0.05);
      noise(s, {
        t,
        dur: 0.055,
        gain: 0.075,
        attack: 0.006,
        filter: "bandpass",
        freq: 3400 * p,
        freqEnd: 2300 * p,
        q: 0.9,
      });
      tone(s, {
        t: t + 0.004,
        type: "triangle",
        freq: 1760 * p,
        dur: 0.045,
        gain: 0.02,
        attack: 0.003,
      });
    },
  },

  // Wooden click, then an open fifth (E5 + B5) shimmering above it.
  cardSelect: {
    wet: 0.2,
    gap: 0.05,
    play(s, t) {
      woodClick(s, t, 0.17, jitter(0.03));
      tone(s, { t: t + 0.012, freq: hz(76), dur: 0.36, gain: 0.055, attack: 0.008 });
      tone(s, { t: t + 0.03, freq: hz(83), dur: 0.42, gain: 0.04, attack: 0.01 });
      tone(s, {
        t: t + 0.012,
        type: "triangle",
        freq: hz(76),
        dur: 0.12,
        gain: 0.02,
        attack: 0.004,
      });
    },
  },

  // Air whoosh as the card travels, landing on a soft marimba note.
  cardPlay: {
    wet: 0.18,
    gap: 0.08,
    play(s, t) {
      noise(s, {
        t,
        dur: 0.2,
        gain: 0.085,
        attack: 0.09,
        env: "pad",
        release: 0.1,
        filter: "bandpass",
        freq: 480,
        freqEnd: 2600,
        q: 0.9,
      });
      const land = t + 0.13;
      woodClick(s, land, 0.07, 0.8);
      marimba(s, land, hz(72), 0.2);
      marimba(s, land + 0.004, hz(60), 0.08);
    },
  },

  // Grounded thump, then a rising fifth (G5 → D6) construction chime.
  buildPlace: {
    wet: 0.25,
    gap: 0.08,
    play(s, t) {
      thump(s, t, 56, 0.32, 0.28);
      tone(s, {
        t,
        type: "triangle",
        freq: 196,
        freqEnd: 130,
        dur: 0.12,
        gain: 0.06,
        attack: 0.003,
        lowpass: 600,
      });
      bell(s, t + 0.06, hz(79), 0.55, 0.1, -0.15);
      bell(s, t + 0.17, hz(86), 0.7, 0.095, 0.15);
    },
  },

  // Three quick grit grains over a dull tap: gravel pressed into place.
  roadPlace: {
    wet: 0.06,
    gap: 0.04,
    play(s, t) {
      const p = jitter(0.08);
      noise(s, {
        t,
        dur: 0.05,
        gain: 0.11,
        attack: 0.002,
        filter: "bandpass",
        freq: 1400 * p,
        q: 0.7,
      });
      noise(s, {
        t: t + 0.026,
        dur: 0.035,
        gain: 0.055,
        attack: 0.002,
        filter: "bandpass",
        freq: 2100 * p,
        q: 0.9,
      });
      noise(s, {
        t: t + 0.05,
        dur: 0.045,
        gain: 0.036,
        attack: 0.003,
        filter: "bandpass",
        freq: 900 * p,
        q: 0.8,
      });
      tone(s, { t, freq: 190 * p, freqEnd: 105 * p, dur: 0.075, gain: 0.14, attack: 0.002 });
    },
  },

  // Muffled rubble with a falling pitch underneath.
  demolish: {
    wet: 0.2,
    gap: 0.12,
    play(s, t) {
      noise(s, {
        t,
        dur: 0.5,
        gain: 0.15,
        attack: 0.008,
        filter: "lowpass",
        freq: 720,
        freqEnd: 150,
      });
      for (let i = 0; i < 5; i++) {
        noise(s, {
          t: t + 0.04 + Math.random() * 0.34,
          dur: 0.06,
          gain: 0.05 + Math.random() * 0.06,
          attack: 0.003,
          filter: "lowpass",
          freq: 380 + Math.random() * 520,
          pan: Math.random() * 0.6 - 0.3,
        });
      }
      tone(s, {
        t,
        type: "triangle",
        freq: 220,
        freqEnd: 55,
        glide: 0.42,
        dur: 0.48,
        gain: 0.12,
        attack: 0.006,
        lowpass: 620,
      });
      tone(s, { t, freq: 92, freqEnd: 40, glide: 0.4, dur: 0.5, gain: 0.21, attack: 0.006 });
    },
  },

  // A rubber-stamp thud answered by a C-major brass chord and bell.
  policyEnact: {
    wet: 0.3,
    gap: 0.15,
    play(s, t) {
      thump(s, t, 68, 0.3, 0.16);
      const chord = t + 0.03;
      brass(s, chord, hz(48), 0.6, 0.11, -0.2);
      brass(s, chord, hz(60), 0.6, 0.1);
      brass(s, chord, hz(64), 0.6, 0.085, 0.2);
      brass(s, chord, hz(67), 0.6, 0.08, -0.1);
      bell(s, chord, hz(72), 0.95, 0.075, 0.1);
      bell(s, chord + 0.012, hz(79), 0.85, 0.05, -0.1);
    },
  },

  // Two clockwork ticks, then G5 → C6 chimes over a distant harbor bell.
  turnAdvance: {
    wet: 0.3,
    gap: 0.2,
    play(s, t) {
      woodClick(s, t, 0.06, 1.25);
      woodClick(s, t + 0.11, 0.045, 1.05);
      bell(s, t + 0.08, hz(60), 1.25, 0.08);
      bell(s, t + 0.08, hz(79), 0.7, 0.12, -0.2);
      bell(s, t + 0.3, hz(84), 0.9, 0.11, 0.2);
    },
  },

  // B5 → E6 "ka-ching" in sine and triangle, with a whisper of till rattle.
  coinGain: {
    wet: 0.2,
    gap: 0.05,
    play(s, t) {
      const p = jitter(0.006);
      noise(s, { t, dur: 0.03, gain: 0.028, attack: 0.001, filter: "highpass", freq: 6000 });
      tone(s, { t, freq: hz(83) * p, dur: 0.09, gain: 0.1, attack: 0.002 });
      tone(s, { t, type: "triangle", freq: hz(83) * p, dur: 0.06, gain: 0.03, attack: 0.002 });
      const ring = t + 0.07;
      tone(s, { t: ring, freq: hz(88) * p, dur: 0.46, gain: 0.11, attack: 0.002 });
      tone(s, { t: ring, type: "triangle", freq: hz(88) * p, dur: 0.2, gain: 0.03, attack: 0.002 });
      tone(s, { t: ring, freq: hz(100) * p, dur: 0.3, gain: 0.022, attack: 0.002 });
    },
  },

  // Far-off ship horn (A2 with a fifth above) and a slow wash of water.
  exportShip: {
    wet: 0.45,
    gap: 0.4,
    play(s, t) {
      const horn = {
        t,
        dur: 1.4,
        attack: 0.2,
        env: "pad",
        release: 0.6,
        type: "sawtooth",
        lowpass: 400,
      } as const;
      tone(s, {
        ...horn,
        freq: 107,
        freqEnd: 110,
        glide: 0.25,
        gain: 0.12,
        detune: -5,
        pan: -0.15,
      });
      tone(s, { ...horn, freq: 107, freqEnd: 110, glide: 0.25, gain: 0.1, detune: 6, pan: 0.15 });
      tone(s, { ...horn, freq: 164.8, gain: 0.05 });
      tone(s, { t, freq: 55, dur: 1.4, gain: 0.14, attack: 0.25, env: "pad", release: 0.6 });
      noise(s, {
        t: t + 0.1,
        dur: 1.9,
        gain: 0.08,
        attack: 0.8,
        env: "pad",
        release: 1,
        filter: "lowpass",
        freq: 420,
        freqEnd: 900,
        q: 0.4,
      });
    },
  },

  // Two rounded pulses falling a minor third (F5 → D5): noticeable, never shrill.
  warningAlert: {
    wet: 0.15,
    gap: 0.3,
    play(s, t) {
      const pulses = [hz(77), hz(74)];
      pulses.forEach((freq, i) => {
        const at = t + i * 0.2;
        tone(s, {
          t: at,
          type: "triangle",
          freq,
          dur: 0.17,
          gain: 0.17,
          attack: 0.012,
          env: "pad",
          release: 0.09,
          lowpass: 1500,
        });
        tone(s, {
          t: at,
          freq: freq / 2,
          dur: 0.17,
          gain: 0.08,
          attack: 0.012,
          env: "pad",
          release: 0.09,
        });
      });
    },
  },

  // Stately three-note call: G3, C4, then a held C-major chord.
  electionStart: {
    wet: 0.35,
    gap: 0.5,
    play(s, t) {
      thump(s, t, 62, 0.2, 0.3);
      brass(s, t, hz(55), 0.3, 0.15);
      brass(s, t, hz(43), 0.3, 0.09);
      brass(s, t + 0.3, hz(60), 0.3, 0.15);
      brass(s, t + 0.3, hz(48), 0.3, 0.09);
      const hold = t + 0.6;
      thump(s, hold, 65, 0.22, 0.34);
      brass(s, hold, hz(67), 1, 0.13, 0.1);
      brass(s, hold, hz(64), 1, 0.1, -0.2);
      brass(s, hold, hz(60), 1, 0.1, 0.2);
      brass(s, hold, hz(48), 1, 0.1);
      bell(s, hold, hz(79), 1.1, 0.04);
    },
  },

  // Cmaj9 climbing arpeggio over a brass bed, topped with a sparkle.
  electionWin: {
    wet: 0.35,
    gap: 0.5,
    play(s, t) {
      brass(s, t, hz(48), 1.5, 0.09, -0.2);
      brass(s, t, hz(55), 1.5, 0.08, 0.2);
      brass(s, t + 0.1, hz(64), 1.4, 0.06);
      const arp = [60, 64, 67, 71, 74, 79];
      arp.forEach((note, i) => {
        const at = t + i * 0.085;
        rhodes(s, at, hz(note), 1.1, 0.1 + i * 0.006, (i / (arp.length - 1)) * 0.6 - 0.3, 1.1);
      });
      const top = t + arp.length * 0.085 + 0.03;
      bell(s, top, hz(86), 1.2, 0.07, 0.2);
      bell(s, top + 0.09, hz(91), 1.3, 0.045, -0.2);
    },
  },

  // E5 – D5 – C5 – A4 sinking over F major into a dim A-minor resolution.
  electionLose: {
    wet: 0.4,
    gap: 0.5,
    play(s, t) {
      const melody = [76, 74, 72, 69];
      melody.forEach((note, i) => {
        const last = i === melody.length - 1;
        rhodes(s, t + i * 0.27, hz(note), last ? 1.6 : 0.8, 0.11 - i * 0.008, 0, 0.8);
      });
      for (const note of [53, 57, 60]) {
        tone(s, {
          t,
          type: "triangle",
          freq: hz(note),
          dur: 0.9,
          gain: 0.04,
          attack: 0.08,
          env: "pad",
          release: 0.4,
          lowpass: 900,
        });
      }
      for (const note of [45, 52, 57, 60]) {
        tone(s, {
          t: t + 0.81,
          type: "triangle",
          freq: hz(note),
          dur: 1.5,
          gain: 0.04,
          attack: 0.1,
          env: "pad",
          release: 0.8,
          lowpass: 800,
        });
      }
    },
  },

  // Tiny dry tick.
  buttonClick: {
    wet: 0.03,
    gap: 0.03,
    play(s, t) {
      const p = jitter(0.03);
      noise(s, {
        t,
        dur: 0.012,
        gain: 0.08,
        attack: 0.001,
        filter: "bandpass",
        freq: 3800 * p,
        q: 1,
      });
      tone(s, { t, freq: 1150 * p, freqEnd: 720 * p, dur: 0.03, gain: 0.12, attack: 0.001 });
    },
  },

  // Two padded low thuds, the second a touch lower: "not that", said gently.
  errorBuzz: {
    wet: 0.05,
    gap: 0.2,
    play(s, t) {
      [1, 0.88].forEach((p, i) => {
        const at = t + i * 0.13;
        tone(s, {
          t: at,
          freq: 170 * p,
          freqEnd: 92 * p,
          glide: 0.08,
          dur: 0.12,
          gain: 0.24,
          attack: 0.004,
        });
        tone(s, {
          t: at,
          type: "triangle",
          freq: 232 * p,
          freqEnd: 170 * p,
          dur: 0.1,
          gain: 0.075,
          attack: 0.005,
          lowpass: 520,
        });
      });
    },
  },
};

// ---------------------------------------------------------------------------
// Ambient soundscape
// ---------------------------------------------------------------------------

interface Chord {
  bass: number;
  notes: number[];
}

interface MoodSpec {
  bpm: number;
  chords: Chord[];
  /** Low-pass cutoff of the music bus: the main "colour" control. */
  cutoff: number;
  bright: number;
  chordGain: number;
  /** Seconds between strummed chord notes. */
  strum: number;
  /** Chance of a melodic note on each eighth of the bar. */
  melody: number;
  water: number;
  breeze: number;
  /** Soft mechanical eighth-note pulse (industrial). */
  pulse?: boolean;
  /** Thin held high note that adds unease (tension). */
  air?: boolean;
  /** Bell glints on the downbeat (celebration). */
  sparkle?: boolean;
}

const MOODS: Record<AmbientMood, MoodSpec> = {
  // Cmaj9 → Am9 → Fmaj7 → G6
  calm: {
    bpm: 54,
    cutoff: 2300,
    bright: 0.9,
    chordGain: 0.085,
    strum: 0.05,
    melody: 0.22,
    water: 0.9,
    breeze: 0.12,
    chords: [
      { bass: 36, notes: [48, 55, 59, 62, 64] },
      { bass: 33, notes: [52, 55, 59, 60, 64] },
      { bass: 41, notes: [53, 57, 60, 64] },
      { bass: 43, notes: [50, 55, 59, 62, 64] },
    ],
  },
  // C6/9 → Am7 → Dm9 → G7sus4: lower, plainer, with a workshop pulse.
  industrial: {
    bpm: 62,
    cutoff: 1500,
    bright: 1.1,
    chordGain: 0.08,
    strum: 0.03,
    melody: 0.14,
    water: 0.6,
    breeze: 0.1,
    pulse: true,
    chords: [
      { bass: 36, notes: [52, 55, 57, 62] },
      { bass: 33, notes: [52, 55, 57, 60] },
      { bass: 38, notes: [53, 57, 60, 64] },
      { bass: 43, notes: [53, 55, 60, 62] },
    ],
  },
  // Am9 → Fmaj7♯11 → Dm9 → E7sus4: the same key seen from its minor side.
  tension: {
    bpm: 48,
    cutoff: 1250,
    bright: 0.75,
    chordGain: 0.08,
    strum: 0.085,
    melody: 0.1,
    water: 0.7,
    breeze: 0.3,
    air: true,
    chords: [
      { bass: 33, notes: [52, 55, 59, 60] },
      { bass: 41, notes: [52, 57, 59, 60] },
      { bass: 38, notes: [53, 57, 60, 64] },
      { bass: 40, notes: [52, 57, 59, 62] },
    ],
  },
  // Cmaj9 → Em7 → Fmaj9 → G6/9: higher voicings, quicker, more melody.
  celebration: {
    bpm: 72,
    cutoff: 3400,
    bright: 1.1,
    chordGain: 0.08,
    strum: 0.035,
    melody: 0.4,
    water: 0.6,
    breeze: 0.1,
    sparkle: true,
    chords: [
      { bass: 36, notes: [55, 59, 62, 64, 67] },
      { bass: 40, notes: [55, 59, 62, 64, 67] },
      { bass: 41, notes: [57, 60, 64, 67] },
      { bass: 43, notes: [59, 62, 64, 69] },
    ],
  },
};

/** How far ahead of the audio clock bars are scheduled. */
const SCHEDULE_AHEAD = 1.2;
const SCHEDULER_INTERVAL_MS = 250;

/**
 * One continuous run of the ambient soundscape. Each enable creates a fresh
 * session that fades in; `stop()` fades it out and then tears down every
 * oscillator, noise bed and timer it owns.
 */
class AmbientSession implements Sink {
  readonly ctx: AudioContext;
  readonly noise: AudioBuffer;
  readonly input: GainNode;

  private readonly out: GainNode;
  private readonly colour: BiquadFilterNode;
  private readonly waterLevel: GainNode;
  private readonly breezeLevel: GainNode;
  private readonly beds: AudioScheduledSourceNode[] = [];
  private readonly nodes: AudioNode[] = [];
  private readonly voices = new Set<AudioScheduledSourceNode>();
  private timer: number | null = null;
  private mood: AmbientMood;
  private nextBar: number;
  private bar = 0;
  private lastMelody = -1;
  private stopped = false;

  constructor(
    ctx: AudioContext,
    dest: AudioNode,
    noiseBuffer: AudioBuffer,
    impulse: AudioBuffer,
    mood: AmbientMood,
  ) {
    this.ctx = ctx;
    this.noise = noiseBuffer;
    this.mood = mood;
    const spec = MOODS[mood];
    const now = ctx.currentTime;

    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.gain.setTargetAtTime(1, now, 0.8);
    this.out.connect(dest);

    // Music: voices → colour filter → out, with a lush reverb send.
    this.colour = ctx.createBiquadFilter();
    this.colour.type = "lowpass";
    this.colour.frequency.value = spec.cutoff;
    this.colour.Q.value = 0.3;
    this.input = ctx.createGain();
    this.input.connect(this.colour);
    this.colour.connect(this.out);
    const send = ctx.createGain();
    send.gain.value = 0.45;
    const reverb = ctx.createConvolver();
    reverb.buffer = impulse;
    const wet = ctx.createGain();
    wet.gain.value = 0.8;
    this.colour.connect(send);
    send.connect(reverb);
    reverb.connect(wet);
    wet.connect(this.out);

    // Harbor water: low-passed noise that swells and brightens on two slow,
    // unrelated LFOs so the waves never settle into an obvious cycle.
    const water = this.loopNoise(1);
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = "lowpass";
    waterFilter.frequency.value = 520;
    waterFilter.Q.value = 0.4;
    const waterSwell = ctx.createGain();
    waterSwell.gain.value = 0.55;
    this.waterLevel = ctx.createGain();
    this.waterLevel.gain.value = spec.water;
    water.connect(waterFilter);
    waterFilter.connect(waterSwell);
    waterSwell.connect(this.waterLevel);
    this.waterLevel.connect(this.out);
    const swellA = this.lfo(0.085);
    this.modulate(swellA, waterSwell.gain, 0.3);
    this.modulate(swellA, waterFilter.frequency, 170);
    this.modulate(this.lfo(0.137), waterSwell.gain, 0.15);

    // Breeze: a wide, quiet band of air drifting on an even slower LFO.
    const breeze = this.loopNoise(0.6);
    const breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = "bandpass";
    breezeFilter.frequency.value = 950;
    breezeFilter.Q.value = 0.45;
    const breezeSwell = ctx.createGain();
    breezeSwell.gain.value = 0.5;
    this.breezeLevel = ctx.createGain();
    this.breezeLevel.gain.value = spec.breeze;
    breeze.connect(breezeFilter);
    breezeFilter.connect(breezeSwell);
    breezeSwell.connect(this.breezeLevel);
    this.breezeLevel.connect(this.out);
    this.modulate(this.lfo(0.047), breezeSwell.gain, 0.35);

    this.nodes.push(
      this.out,
      this.colour,
      this.input,
      send,
      reverb,
      wet,
      waterFilter,
      waterSwell,
      this.waterLevel,
      breezeFilter,
      breezeSwell,
      this.breezeLevel,
    );

    this.nextBar = now + 0.35;
    this.tick();
    this.timer = window.setInterval(this.tick, SCHEDULER_INTERVAL_MS);
  }

  track(src: AudioScheduledSourceNode): void {
    this.voices.add(src);
    src.addEventListener("ended", () => this.voices.delete(src), { once: true });
  }

  /** Mood changes glide in: levels and colour ramp now, harmony follows at the next bar. */
  setMood(mood: AmbientMood): void {
    if (this.stopped || mood === this.mood) return;
    this.mood = mood;
    const spec = MOODS[mood];
    const now = this.ctx.currentTime;
    this.colour.frequency.setTargetAtTime(spec.cutoff, now, 1.2);
    this.waterLevel.gain.setTargetAtTime(spec.water, now, 1.2);
    this.breezeLevel.gain.setTargetAtTime(spec.breeze, now, 1.2);
  }

  /** Fades out, then stops and disconnects everything this session created. */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.out.gain.setTargetAtTime(0, this.ctx.currentTime, 0.22);
    window.setTimeout(() => this.dispose(), 1500);
  }

  private dispose(): void {
    for (const src of [...this.voices, ...this.beds]) {
      try {
        src.stop();
      } catch {
        // Already stopped.
      }
    }
    this.voices.clear();
    for (const node of [...this.beds, ...this.nodes]) {
      try {
        node.disconnect();
      } catch {
        // Already disconnected.
      }
    }
  }

  private loopNoise(rate: number): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = rate;
    src.start(0, Math.random() * this.noise.duration * 0.9);
    this.beds.push(src);
    return src;
  }

  private lfo(rate: number): OscillatorNode {
    const osc = this.ctx.createOscillator();
    osc.frequency.value = rate;
    osc.start();
    this.beds.push(osc);
    return osc;
  }

  private modulate(source: AudioNode, target: AudioParam, depth: number): void {
    const amount = this.ctx.createGain();
    amount.gain.value = depth;
    source.connect(amount);
    amount.connect(target);
    this.nodes.push(amount);
  }

  private readonly tick = (): void => {
    if (this.stopped) return;
    const now = this.ctx.currentTime;
    // If timers were throttled and we fell behind, pick up from "now" instead
    // of rushing through the bars that were missed.
    if (this.nextBar < now - 0.05) this.nextBar = now + 0.1;
    while (this.nextBar < now + SCHEDULE_AHEAD) {
      const spec = MOODS[this.mood];
      const barDur = (60 / spec.bpm) * 4;
      this.scheduleBar(this.nextBar, spec, barDur);
      this.nextBar += barDur;
      this.bar++;
    }
  };

  private scheduleBar(t: number, spec: MoodSpec, barDur: number): void {
    const chord = spec.chords[this.bar % spec.chords.length];
    if (!chord) return;
    const eighth = barDur / 8;

    // Bass: a sine for weight plus a soft octave so it survives small speakers.
    const bass = hz(chord.bass);
    tone(this, {
      t,
      freq: bass,
      dur: barDur * 0.95,
      gain: 0.1,
      attack: 0.05,
      env: "pad",
      release: barDur * 0.5,
    });
    tone(this, {
      t,
      type: "triangle",
      freq: bass * 2,
      dur: barDur * 0.6,
      gain: 0.025,
      attack: 0.03,
      lowpass: 500,
    });

    // Chord: strummed upward with humanised timing and velocity, ringing into the next bar.
    chord.notes.forEach((note, i) => {
      const at = t + i * spec.strum * (0.8 + Math.random() * 0.4) + Math.random() * 0.008;
      const pan = (i % 2 === 0 ? -1 : 1) * (0.1 + Math.random() * 0.2);
      rhodes(
        this,
        at,
        hz(note),
        barDur * 1.25,
        spec.chordGain * (0.82 + Math.random() * 0.3),
        pan,
        spec.bright,
      );
    });

    // Melody: occasional chord tones an octave up, never the same note twice running.
    const pool = chord.notes.slice(-3).map((note) => note + 12);
    for (let step = 2; step < 8; step++) {
      if (Math.random() > spec.melody) continue;
      let pick = Math.floor(Math.random() * pool.length);
      if (pool[pick] === this.lastMelody) pick = (pick + 1) % pool.length;
      const note = pool[pick];
      if (note === undefined) continue;
      this.lastMelody = note;
      const at = t + step * eighth + Math.random() * 0.012;
      rhodes(
        this,
        at,
        hz(note),
        eighth * 5,
        spec.chordGain * 0.6,
        Math.random() * 0.8 - 0.4,
        spec.bright * 0.8,
      );
    }

    if (spec.pulse) {
      for (let step = 0; step < 8; step++) {
        const at = t + step * eighth;
        const accent = step % 2 === 0;
        noise(this, {
          t: at,
          dur: 0.04,
          gain: accent ? 0.02 : 0.011,
          attack: 0.002,
          filter: "bandpass",
          freq: 1800,
          q: 2,
        });
        if (step % 4 === 0)
          tone(this, {
            t: at,
            freq: 84,
            freqEnd: 55,
            glide: 0.08,
            dur: 0.18,
            gain: 0.07,
            attack: 0.004,
          });
      }
    }

    if (spec.air) {
      const top = chord.notes[chord.notes.length - 1];
      if (top !== undefined) {
        tone(this, {
          t,
          freq: hz(top + 12),
          dur: barDur,
          gain: 0.012,
          attack: barDur * 0.4,
          env: "pad",
          release: barDur * 0.5,
        });
      }
    }

    if (spec.sparkle) {
      const top = chord.notes[chord.notes.length - 1];
      if (top !== undefined) {
        bell(this, t + eighth * 0.5, hz(top + 12), 1.4, 0.022, 0.3);
        if (Math.random() < 0.5) bell(this, t + eighth * 4.5, hz(top + 19), 1.2, 0.016, -0.3);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

interface Graph {
  master: GainNode;
  sfxBus: GainNode;
  sfxReverb: ConvolverNode;
  ambientBus: GainNode;
  noise: AudioBuffer;
  impulse: AudioBuffer;
}

const MAX_SFX_GROUPS = 24;
/** Time constant for volume/mute ramps: fast enough to feel instant, slow enough not to click. */
const RAMP = 0.025;

/** Slider position → gain. Slightly curved so the low end of the slider is usable. */
const volumeCurve = (v: number): number => clamp01(v) ** 1.5;
/** Keeps the soundscape underneath the effects even with its slider at maximum. */
const AMBIENT_HEADROOM = 0.55;
const ambientGain = (v: number): number => volumeCurve(v) * AMBIENT_HEADROOM;
/** After unlock(), effects may be queued this long while the context spins up. */
const UNLOCK_GRACE_MS = 400;

function createNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 2);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** Synthesised room: decaying stereo noise that darkens over time, like a warm hall. */
function createImpulse(ctx: AudioContext): AudioBuffer {
  const seconds = 2.2;
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const preDelay = Math.floor(ctx.sampleRate * 0.008);
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    let lp = 0;
    for (let i = preDelay; i < length; i++) {
      const progress = (i - preDelay) / (length - preDelay);
      lp += (Math.random() * 2 - 1 - lp) * (0.55 - 0.47 * progress);
      data[i] = lp * Math.exp(-progress * 6.5);
    }
  }
  return buffer;
}

/**
 * Identity below ±0.6 (so normal playback is untouched), then a tanh shoulder
 * that eases overloads towards a ceiling just under full scale.
 */
function createSoftClipCurve(): Float32Array<ArrayBuffer> {
  const size = 2049;
  const knee = 0.6;
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    const mag = Math.abs(x);
    const shaped = mag <= knee ? mag : knee + (1 - knee) * Math.tanh((mag - knee) / (1 - knee));
    curve[i] = Math.sign(x) * shaped;
  }
  return curve;
}

function getAudioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext;
}

const isHidden = (): boolean => typeof document !== "undefined" && document.hidden;

class Engine implements SoundEngine {
  private readonly prefs: AudioPrefs = loadPrefs();
  private readonly listeners = new Set<() => void>();
  private readonly lastPlayed = new Map<SoundEffectId, number>();
  private mood: AmbientMood = "calm";
  private ctx: AudioContext | null = null;
  private graph: Graph | null = null;
  private ambient: AmbientSession | null = null;
  private activeGroups = 0;
  private unavailable = false;
  private resuming = false;
  private unlockedAt = Number.NEGATIVE_INFINITY;

  unlock = (): void => {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.unlockedAt = Date.now();
    if (ctx.state === "running") {
      this.syncAmbient();
      return;
    }
    this.resume(ctx);
  };

  isUnlocked = (): boolean => this.ctx?.state === "running";

  playSfx = (id: SoundEffectId): void => {
    const { ctx, graph } = this;
    if (!ctx || !graph || this.prefs.muted || this.prefs.sfxVolume <= 0) return;
    if (ctx.state !== "running") {
      // A context takes a moment to start after unlock(); effects fired by that
      // same gesture are queued on its (still frozen) clock so the first click
      // is heard. Otherwise we were interrupted (iOS call, tab suspend): try to
      // recover and drop this one rather than replaying it late.
      const starting = ctx.state === "suspended" && Date.now() - this.unlockedAt < UNLOCK_GRACE_MS;
      if (!starting) {
        this.resume(ctx);
        return;
      }
    }
    const recipe = SFX[id] as SfxRecipe | undefined;
    if (!recipe) return;
    const now = ctx.currentTime;
    const last = this.lastPlayed.get(id);
    if (last !== undefined && now - last < recipe.gap) return;
    if (this.activeGroups >= MAX_SFX_GROUPS) return;
    this.lastPlayed.set(id, now);

    const input = ctx.createGain();
    input.connect(graph.sfxBus);
    let send: GainNode | null = null;
    if (recipe.wet > 0) {
      send = ctx.createGain();
      send.gain.value = recipe.wet;
      input.connect(send);
      send.connect(graph.sfxReverb);
    }
    let endTime = now;
    const sink: Sink = {
      ctx,
      input,
      noise: graph.noise,
      track: (_src, end) => {
        if (end > endTime) endTime = end;
      },
    };
    try {
      recipe.play(sink, now + 0.012);
    } catch {
      // A synthesis hiccup must never break gameplay.
    }
    this.activeGroups++;
    window.setTimeout(
      () => {
        this.activeGroups--;
        input.disconnect();
        send?.disconnect();
      },
      (endTime - now + 0.25) * 1000,
    );
  };

  setMuted = (muted: boolean): void => {
    if (this.prefs.muted === muted) return;
    this.prefs.muted = muted;
    if (this.ctx && this.graph) {
      this.graph.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, RAMP);
    }
    this.syncAmbient();
    this.commit();
  };

  isMuted = (): boolean => this.prefs.muted;

  setSfxVolume = (v: number): void => {
    if (!Number.isFinite(v)) return;
    const next = clamp01(v);
    if (next === this.prefs.sfxVolume) return;
    this.prefs.sfxVolume = next;
    if (this.ctx && this.graph) {
      this.graph.sfxBus.gain.setTargetAtTime(volumeCurve(next), this.ctx.currentTime, RAMP);
    }
    this.commit();
  };

  getSfxVolume = (): number => this.prefs.sfxVolume;

  setAmbientEnabled = (enabled: boolean): void => {
    if (this.prefs.ambientEnabled === enabled) return;
    this.prefs.ambientEnabled = enabled;
    this.syncAmbient();
    this.commit();
  };

  isAmbientEnabled = (): boolean => this.prefs.ambientEnabled;

  setAmbientVolume = (v: number): void => {
    if (!Number.isFinite(v)) return;
    const next = clamp01(v);
    if (next === this.prefs.ambientVolume) return;
    this.prefs.ambientVolume = next;
    if (this.ctx && this.graph) {
      this.graph.ambientBus.gain.setTargetAtTime(ambientGain(next), this.ctx.currentTime, RAMP * 2);
    }
    this.commit();
  };

  getAmbientVolume = (): number => this.prefs.ambientVolume;

  setAmbientMood = (mood: AmbientMood): void => {
    if (this.mood === mood || !(mood in MOODS)) return;
    this.mood = mood;
    this.ambient?.setMood(mood);
    this.notify();
  };

  getAmbientMood = (): AmbientMood => this.mood;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Tears everything down (used when the module is hot-replaced in dev). */
  dispose = (): void => {
    this.ambient?.stop();
    this.ambient = null;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleEnvironmentChange);
    }
    const ctx = this.ctx;
    this.ctx = null;
    this.graph = null;
    if (ctx) {
      ctx.removeEventListener("statechange", this.handleEnvironmentChange);
      ctx.close().catch(() => {});
    }
  };

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (this.unavailable) return null;
    const Ctor = getAudioContextCtor();
    if (!Ctor) {
      this.unavailable = true;
      return null;
    }
    try {
      const ctx = new Ctor({ latencyHint: "interactive" });
      this.graph = this.buildGraph(ctx);
      this.ctx = ctx;
      ctx.addEventListener("statechange", this.handleEnvironmentChange);
      document.addEventListener("visibilitychange", this.handleEnvironmentChange);
      return ctx;
    } catch {
      this.unavailable = true;
      this.graph = null;
      return null;
    }
  }

  private buildGraph(ctx: AudioContext): Graph {
    const master = ctx.createGain();
    master.gain.value = this.prefs.muted ? 0 : 1;
    // Safety net for stacked effects. A static soft-clip curve is used rather
    // than a DynamicsCompressorNode: it adds no look-ahead latency to tactile
    // UI sounds and has no make-up gain or start-up pumping.
    const softClip = ctx.createWaveShaper();
    softClip.curve = createSoftClipCurve();
    master.connect(softClip);
    softClip.connect(ctx.destination);

    const sfxBus = ctx.createGain();
    sfxBus.gain.value = volumeCurve(this.prefs.sfxVolume);
    sfxBus.connect(master);
    const ambientBus = ctx.createGain();
    ambientBus.gain.value = ambientGain(this.prefs.ambientVolume);
    ambientBus.connect(master);

    const impulse = createImpulse(ctx);
    const sfxReverb = ctx.createConvolver();
    sfxReverb.buffer = impulse;
    sfxReverb.connect(sfxBus);

    return { master, sfxBus, sfxReverb, ambientBus, noise: createNoiseBuffer(ctx), impulse };
  }

  private resume(ctx: AudioContext): void {
    // Without a user gesture the promise can stay pending; don't pile up more.
    if (this.resuming) return;
    this.resuming = true;
    ctx.resume().then(
      () => {
        this.resuming = false;
        this.syncAmbient();
      },
      () => {
        // Not allowed yet (no user gesture): the next unlock() will retry.
        this.resuming = false;
      },
    );
  }

  /** Context state or tab visibility changed. */
  private readonly handleEnvironmentChange = (): void => {
    this.syncAmbient();
    // `isUnlocked()` may have flipped; let UI controls refresh.
    this.notify();
  };

  /**
   * Single source of truth for whether the soundscape should be playing:
   * opted in, not muted, context running and the tab visible.
   */
  private syncAmbient(): void {
    const { ctx, graph } = this;
    const shouldRun =
      ctx !== null &&
      graph !== null &&
      ctx.state === "running" &&
      this.prefs.ambientEnabled &&
      !this.prefs.muted &&
      !isHidden();
    if (shouldRun && !this.ambient) {
      try {
        this.ambient = new AmbientSession(
          ctx,
          graph.ambientBus,
          graph.noise,
          graph.impulse,
          this.mood,
        );
      } catch {
        this.ambient = null;
      }
    } else if (!shouldRun && this.ambient) {
      this.ambient.stop();
      this.ambient = null;
    }
  }

  private commit(): void {
    savePrefs(this.prefs);
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // One faulty subscriber must not silence the others.
      }
    }
  }
}

const engine = new Engine();

if (import.meta.hot) {
  // Avoid a second AudioContext (and doubled ambience) after a hot update.
  import.meta.hot.dispose(() => engine.dispose());
}

export const soundEngine: SoundEngine = engine;
