import type { GeneratorChannelState } from "./ymfm-synth";

export interface NesPatch {
  waveform: "pulse" | "triangle" | "noise-long" | "noise-short";
  duty: 0 | 1 | 2 | 3;
  attackMs: number;
  decayMs: number;
  sustain: number;
  releaseMs: number;
}

type OscillatorState = { phase: number; noiseRegister: number };
type Oscillator = (state: OscillatorState, step: number) => number;

type Voice<GainEnvelope> = OscillatorState & {
  channel: number; pitch: number; velocity: number; gainEnvelope?: GainEnvelope;
  age: number; held: boolean; releaseFrame: number; releaseLevel: number;
  cents: number; step: number;
};

const pulseWidths = [1 / 8, 1 / 4, 1 / 2, 1 / 4] as const;
const ntscCpuHz = 1789773;
const ntscNoisePeriods = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
const noiseClocks = ntscNoisePeriods.map(period => ntscCpuHz / period);
const noiseBoundaries = noiseClocks.slice(1).map((clock, idx) => Math.sqrt(clock * noiseClocks[idx]));

function noiseClock(pitchHz: number) {
  // Map the MIDI note to the clock of a 32-step cycle, then select the closest hardware rate in pitch.
  const clock = pitchHz * 32;
  const idx = noiseBoundaries.findIndex(boundary => clock >= boundary);
  return noiseClocks[idx === -1 ? noiseClocks.length - 1 : idx];
}

function makeTone(area: (phase: number) => number): Oscillator {
  // Average the area under the steps over this audio frame. The area is periodic because each cycle has zero mean.
  return (state, step) => {
    const start = state.phase, end = start + step;
    state.phase = end - Math.floor(end);
    return step > 0 && step < 0.5 ? (area(state.phase) - area(start)) / step : 0;
  };
}

function makePulse(duty: NesPatch["duty"]) {
  // The high segment starts on the second hardware step. Duty 3 inverts duty 1.
  const width = pulseWidths[duty], scale = duty === 3 ? -2 : 2;
  return makeTone(phase => (Math.max(0, Math.min(width, phase - 1 / 8)) - phase * width) * scale);
}

const triangleSteps = Array.from({ length: 32 }, (_, idx) => idx < 16 ? 15 - 2 * idx : 2 * idx - 47);
const triangleAreas = new Int16Array(32);
for (let idx = 1; idx < triangleAreas.length; idx++) triangleAreas[idx] = triangleAreas[idx - 1] + triangleSteps[idx - 1];
const triangle = makeTone(phase => {
  const position = phase * 32, idx = Math.floor(position);
  return (triangleAreas[idx] + triangleSteps[idx] * (position - idx)) / (32 * 15);
});

function makeNoise(tap: 1 | 6): Oscillator {
  return (state, step) => {
    let remaining = state.phase + step, register = state.noiseRegister;
    if (remaining < 1) {
      state.phase = remaining;
      return 1 - 2 * (register & 1);
    }
    let area = (1 - state.phase) * (1 - 2 * (register & 1));
    while (remaining >= 1) {
      const feedback = (register ^ (register >> tap)) & 1;
      register = (register >> 1) | (feedback << 14);
      remaining -= 1;
      area += Math.min(1, remaining) * (1 - 2 * (register & 1));
    }
    state.phase = remaining;
    state.noiseRegister = register;
    return area / step;
  };
}

export class NesSynth<GainEnvelope> {
  private readonly voices = new Map<number, Voice<GainEnvelope>>();
  private readonly noteBends = new Map<string, number>();
  private readonly oscillator: Oscillator;
  private readonly hasNoiseClock: boolean;
  private readonly attackFrames: number;
  private readonly decayFrames: number;
  private readonly sustain: number;
  private readonly releaseFrames: number;
  private sequence = 0;

  constructor(patch: NesPatch, private readonly sampleRate: number, private readonly channelState: (channel: number) => GeneratorChannelState, private readonly gainAt: (envelope: GainEnvelope, position: number) => number) {
    this.hasNoiseClock = patch.waveform === "noise-long" || patch.waveform === "noise-short";
    if (patch.waveform === "pulse") this.oscillator = makePulse(patch.duty);
    else if (patch.waveform === "triangle") this.oscillator = triangle;
    else this.oscillator = makeNoise(patch.waveform === "noise-short" ? 6 : 1);
    this.attackFrames = Math.round(patch.attackMs * sampleRate / 1000);
    this.decayFrames = Math.round(patch.decayMs * sampleRate / 1000);
    this.sustain = patch.sustain;
    this.releaseFrames = Math.round(patch.releaseMs * sampleRate / 1000);
  }

  get voiceCount() { return this.voices.size; }

  noteOn(channel: number, pitch: number, velocity: number, gainEnvelope?: GainEnvelope) {
    const attack = ++this.sequence;
    this.voices.set(attack, { channel, pitch, velocity: velocity / 127, gainEnvelope, phase: 0, noiseRegister: 1, age: 0, held: true, releaseFrame: -1, releaseLevel: 0, cents: NaN, step: 0 });
    return attack;
  }

  noteOff(attack: number) { const voice = this.voices.get(attack); if (voice) voice.held = false; }

  noteBend(channel: number, pitch: number, value: number) { this.noteBends.set(`${channel}:${pitch}`, value); }

  controller(channel: number, controller: number) {
    if (controller === 120 || (controller >= 123 && controller <= 127)) {
      for (const [attack, voice] of this.voices) {
        if (voice.channel !== channel) continue;
        if (controller === 120) this.voices.delete(attack);
        else voice.held = false;
      }
    }
    if (controller === 120 || controller === 121) {
      for (const key of this.noteBends.keys()) if (key.startsWith(`${channel}:`)) this.noteBends.delete(key);
    }
  }

  private heldLevel(age: number) {
    if (age < this.attackFrames) return age / this.attackFrames;
    const decayAge = age - this.attackFrames;
    if (decayAge < this.decayFrames) return 1 - (1 - this.sustain) * decayAge / this.decayFrames;
    return this.sustain;
  }

  private startRelease(voice: Voice<GainEnvelope>) {
    if (voice.releaseFrame >= 0) return;
    voice.held = false;
    voice.releaseLevel = this.heldLevel(voice.age);
    voice.releaseFrame = 0;
  }

  render(left: Float32Array, right: Float32Array, offset: number, frames: number, tick: () => number) {
    const position = tick(), end = offset + frames;
    for (const [attack, voice] of this.voices) {
      const state = this.channelState(voice.channel);
      if (!voice.held && !state.sustain) this.startRelease(voice);
      const releasing = voice.releaseFrame >= 0;
      if (releasing && (voice.releaseLevel === 0 || voice.releaseFrame >= this.releaseFrames)) { this.voices.delete(attack); continue; }
      const noteBend = this.noteBends.get(`${voice.channel}:${voice.pitch}`);
      const cents = state.cents + (noteBend ?? state.bend) * state.bendRange * 100;
      if (voice.cents !== cents) {
        const frequency = 440 * 2 ** ((voice.pitch - 69 + cents / 100) / 12);
        voice.step = (this.hasNoiseClock ? noiseClock(frequency) : frequency) / this.sampleRate;
        voice.cents = cents;
      }
      const gain = state.muted ? 0 : state.gain * voice.velocity * (voice.gainEnvelope === undefined ? 1 : this.gainAt(voice.gainEnvelope, position)) * 0.25;
      const pan = Math.max(-1, Math.min(1, state.pan));
      const leftGain = gain * Math.cos((pan + 1) * Math.PI / 4), rightGain = gain * Math.sin((pan + 1) * Math.PI / 4);
      const voiceEnd = releasing ? Math.min(end, offset + this.releaseFrames - voice.releaseFrame) : end;
      for (let idx = offset; idx < voiceEnd; idx++) {
        const level = releasing ? voice.releaseLevel * (1 - voice.releaseFrame++ / this.releaseFrames) : this.heldLevel(voice.age++);
        const sample = this.oscillator(voice, voice.step) * level;
        left[idx] += sample * leftGain;
        right[idx] += sample * rightGain;
      }
      if (voice.releaseFrame >= this.releaseFrames) this.voices.delete(attack);
    }
  }

  stopAll(immediate: boolean) {
    if (immediate) { this.voices.clear(); this.noteBends.clear(); return; }
    for (const voice of this.voices.values()) this.startRelease(voice);
  }
}
