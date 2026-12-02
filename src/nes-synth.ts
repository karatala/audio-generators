import type { GeneratorChannelState } from "./ymfm-synth";

export interface NesWaveTable {
  levels: 16 | 32 | 64;
  steps: number[];
}

export interface NesStepEnvelopes {
  stepMs: number;
  volume?: number[];
  pitch?: number[];
  duty?: (0 | 1 | 2 | 3)[];
}

export interface NesPatch {
  waveform: "pulse" | "triangle" | "noise-long" | "noise-short" | "custom";
  duty: 0 | 1 | 2 | 3;
  attackMs: number;
  decayMs: number;
  sustain: number;
  releaseMs: number;
  customWave?: NesWaveTable;
  stepEnvelopes?: NesStepEnvelopes;
}

type OscillatorState = { phase: number; noiseRegister: number };
type Oscillator = (state: OscillatorState, step: number) => number;
type EnvelopeStep = { endFrame: number; volume: number; pitchScale: number; oscillator: Oscillator };

type Voice<GainEnvelope> = OscillatorState & {
  channel: number; pitch: number; velocity: number; gainEnvelope?: GainEnvelope;
  age: number; held: boolean; releaseFrame: number; releaseLevel: number;
  cents: number; frequency: number; envelopeStep: number;
};

const pulseWidths = [1 / 8, 1 / 4, 1 / 2, 1 / 4] as const;
const ntscCpuHz = 1789773;
const ntscNoisePeriods = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
const noiseClocks = ntscNoisePeriods.map(period => ntscCpuHz / period);
const noiseBoundaries = noiseClocks.slice(1).map((clock, idx) => Math.sqrt(clock * noiseClocks[idx]));

function noiseClock(pitchHz: number) {
  // Map the MIDI note to the clock of a 32-step cycle, then select the closest hardware rate in pitch.
  const clock = pitchHz * 32;
  let idx = 0;
  while (idx < noiseBoundaries.length && clock < noiseBoundaries[idx]) idx++;
  return noiseClocks[idx];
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

const pulses = [makePulse(0), makePulse(1), makePulse(2), makePulse(3)] as const;

function makeSteppedWave(steps: readonly number[], span: number) {
  const count = steps.length;
  const mean = steps.reduce((sum, level) => sum + level, 0) / count;
  const centered = Float64Array.from(steps, level => level - mean);
  const areas = new Float64Array(count);
  for (let idx = 1; idx < count; idx++) areas[idx] = areas[idx - 1] + centered[idx - 1];
  return makeTone(phase => {
    const position = phase * count, idx = Math.floor(position);
    return (areas[idx] + centered[idx] * (position - idx)) / (count * span / 2);
  });
}

const triangle = makeSteppedWave(Array.from({ length: 32 }, (_, idx) => idx < 16 ? 15 - idx : idx - 16), 15);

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

function compileSteps(patch: NesPatch, sampleRate: number): EnvelopeStep[] {
  let oscillator: Oscillator;
  if (patch.waveform === "pulse") oscillator = pulses[patch.duty];
  else if (patch.waveform === "triangle") oscillator = triangle;
  else if (patch.waveform === "custom") {
    const table = patch.customWave!;
    oscillator = makeSteppedWave(table.steps, table.levels - 1);
  } else oscillator = makeNoise(patch.waveform === "noise-short" ? 6 : 1);
  const envelopes = patch.stepEnvelopes, volume = envelopes?.volume, pitch = envelopes?.pitch;
  const duty = patch.waveform === "pulse" ? envelopes?.duty : undefined;
  const count = Math.max(1, volume?.length ?? 0, pitch?.length ?? 0, duty?.length ?? 0);
  const stepMs = envelopes?.stepMs ?? 0;
  return Array.from({ length: count }, (_, idx) => {
    const dutyValue = duty?.[Math.min(idx, duty.length - 1)];
    return {
      endFrame: idx === count - 1 ? Infinity : Math.ceil((idx + 1) * stepMs * sampleRate / 1000),
      volume: (volume?.[Math.min(idx, volume.length - 1)] ?? 15) / 15,
      pitchScale: 2 ** ((pitch?.[Math.min(idx, pitch.length - 1)] ?? 0) / 12),
      oscillator: dutyValue === undefined ? oscillator : pulses[dutyValue],
    };
  });
}

export class NesSynth<GainEnvelope> {
  private readonly voices = new Map<number, Voice<GainEnvelope>>();
  private readonly noteBends = new Map<string, number>();
  private readonly steps: readonly EnvelopeStep[];
  private readonly hasNoiseClock: boolean;
  private readonly attackFrames: number;
  private readonly decayFrames: number;
  private readonly sustain: number;
  private readonly releaseFrames: number;
  private sequence = 0;

  constructor(patch: NesPatch, private readonly sampleRate: number, private readonly channelState: (channel: number) => GeneratorChannelState, private readonly gainAt: (envelope: GainEnvelope, position: number) => number) {
    this.hasNoiseClock = patch.waveform === "noise-long" || patch.waveform === "noise-short";
    this.steps = compileSteps(patch, sampleRate);
    this.attackFrames = Math.round(patch.attackMs * sampleRate / 1000);
    this.decayFrames = Math.round(patch.decayMs * sampleRate / 1000);
    this.sustain = patch.sustain;
    this.releaseFrames = Math.round(patch.releaseMs * sampleRate / 1000);
  }

  get voiceCount() { return this.voices.size; }

  noteOn(channel: number, pitch: number, velocity: number, gainEnvelope?: GainEnvelope) {
    const attack = ++this.sequence;
    this.voices.set(attack, { channel, pitch, velocity: velocity / 127, gainEnvelope, phase: 0, noiseRegister: 1, age: 0, held: true, releaseFrame: -1, releaseLevel: 0, cents: NaN, frequency: 0, envelopeStep: 0 });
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
        voice.frequency = 440 * 2 ** ((voice.pitch - 69 + cents / 100) / 12);
        voice.cents = cents;
      }
      const gain = state.muted ? 0 : state.gain * voice.velocity * (voice.gainEnvelope === undefined ? 1 : this.gainAt(voice.gainEnvelope, position)) * 0.25;
      const pan = Math.max(-1, Math.min(1, state.pan));
      const leftGain = gain * Math.cos((pan + 1) * Math.PI / 4), rightGain = gain * Math.sin((pan + 1) * Math.PI / 4);
      const voiceEnd = releasing ? Math.min(end, offset + this.releaseFrames - voice.releaseFrame) : end;
      let idx = offset;
      while (idx < voiceEnd) {
        while (voice.age >= this.steps[voice.envelopeStep].endFrame) voice.envelopeStep++;
        const step = this.steps[voice.envelopeStep], frequency = voice.frequency * step.pitchScale;
        const phaseStep = (this.hasNoiseClock ? noiseClock(frequency) : frequency) / this.sampleRate;
        const stepEnd = releasing ? voiceEnd : Math.min(voiceEnd, idx + step.endFrame - voice.age);
        for (; idx < stepEnd; idx++) {
          const level = releasing ? voice.releaseLevel * (1 - voice.releaseFrame++ / this.releaseFrames) : this.heldLevel(voice.age++);
          const sample = step.oscillator(voice, phaseStep) * level * step.volume;
          left[idx] += sample * leftGain;
          right[idx] += sample * rightGain;
        }
      }
      if (voice.releaseFrame >= this.releaseFrames) this.voices.delete(attack);
    }
  }

  stopAll(immediate: boolean) {
    if (immediate) { this.voices.clear(); this.noteBends.clear(); return; }
    for (const voice of this.voices.values()) this.startRelease(voice);
  }
}
