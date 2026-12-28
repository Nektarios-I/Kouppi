"use client";

/**
 * The game's sounds. They are made in the browser: nothing to download, and no other website
 * learns who is playing. A sound that cannot play is skipped; it must never stop the game.
 */

type Tone = {
  /** Seconds after the start of the sound. */
  at?: number;
  seconds: number;
  /** Start pitch in Hz, and the pitch it slides to. Leave out for a rustle, as of paper. */
  hz?: number;
  to?: number;
  wave?: OscillatorType;
  gain?: number;
  /** Which part of the rustle is heard, in Hz. */
  filter?: number;
};

const chip = (at: number): Tone[] => [
  { at, seconds: 0.05, hz: 3200, to: 2400, wave: "triangle", gain: 0.5 },
  { at, seconds: 0.03, filter: 5000, gain: 0.35 },
];

const SOUNDS = {
  cardDeal: [{ seconds: 0.12, filter: 2600, gain: 0.6 }],
  cardFlip: [{ seconds: 0.07, filter: 3600, gain: 0.7 }],
  cardShuffle: [0, 0.07, 0.14, 0.21, 0.28].map((at) => ({ at, seconds: 0.06, filter: 2200, gain: 0.45 })),
  chipBet: chip(0),
  chipStack: [...chip(0), ...chip(0.07), ...chip(0.15)],
  win: [523, 659, 784, 1047].map((hz, i) => ({ at: i * 0.11, seconds: 0.28, hz, wave: "triangle" as const, gain: 0.5 })),
  lose: [392, 311].map((hz, i) => ({ at: i * 0.18, seconds: 0.32, hz, to: hz * 0.94, wave: "triangle" as const, gain: 0.45 })),
  yourTurn: [660, 880].map((hz, i) => ({ at: i * 0.13, seconds: 0.25, hz, gain: 0.45 })),
  timer: [{ seconds: 0.04, hz: 1000, gain: 0.5 }],
  buttonClick: [{ seconds: 0.03, hz: 1500, to: 900, wave: "triangle", gain: 0.35 }],
  notification: [{ seconds: 0.3, hz: 880, gain: 0.35 }],
  error: [{ seconds: 0.2, hz: 220, to: 180, wave: "square", gain: 0.15 }],
} satisfies Record<string, Tone[]>;

export type SoundName = keyof typeof SOUNDS;

let masterVolume = 0.5;
let sfxVolume = 0.7;
let isMuted = false;
let context: AudioContext | null = null;
let rustle: AudioBuffer | null = null;

const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const between = (n: number) => Math.max(0, Math.min(1, n));

export function subscribeToSoundState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const getSoundState = () => ({ masterVolume, sfxVolume, isMuted });

export function setMasterVolume(volume: number) {
  masterVolume = between(volume);
  changed();
}

export function setSfxVolume(volume: number) {
  sfxVolume = between(volume);
  changed();
}

export function toggleMute(): boolean {
  isMuted = !isMuted;
  changed();
  return isMuted;
}

function start(ctx: AudioContext, tone: Tone, volume: number) {
  const from = ctx.currentTime + (tone.at ?? 0);
  const end = from + tone.seconds;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, from);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume * (tone.gain ?? 0.5)), from + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  gain.connect(ctx.destination);

  let source: AudioScheduledSourceNode;
  if (tone.hz) {
    const oscillator = ctx.createOscillator();
    oscillator.type = tone.wave ?? "sine";
    oscillator.frequency.setValueAtTime(tone.hz, from);
    if (tone.to) oscillator.frequency.exponentialRampToValueAtTime(tone.to, end);
    oscillator.connect(gain);
    source = oscillator;
  } else {
    if (!rustle) {
      rustle = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate);
      const data = rustle.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = rustle;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = tone.filter ?? 3000;
    noise.connect(filter).connect(gain);
    source = noise;
  }
  source.start(from);
  source.stop(end + 0.02);
}

export function playSound(name: SoundName, options?: { volume?: number }): void {
  const volume = masterVolume * sfxVolume * (options?.volume ?? 1);
  if (typeof window === "undefined" || isMuted || volume <= 0) return;
  // Browsers allow sound only after the first tap or key press.
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  try {
    context ??= new AudioContext();
    // Phones pause sound while the game is in the background.
    if (context.state !== "running") void context.resume().catch(() => {});
    for (const tone of SOUNDS[name]) start(context, tone, volume);
  } catch {
    // No sound on this device.
  }
}

export const GameSounds = {
  deal: () => playSound("cardDeal"),
  flip: () => playSound("cardFlip"),
  shuffle: () => playSound("cardShuffle"),
  bet: () => playSound("chipBet"),
  chips: () => playSound("chipStack"),
  win: () => playSound("win"),
  lose: () => playSound("lose"),
  yourTurn: () => playSound("yourTurn"),
  timerTick: () => playSound("timer", { volume: 0.3 }),
  click: () => playSound("buttonClick", { volume: 0.5 }),
  notify: () => playSound("notification"),
  error: () => playSound("error"),
};
