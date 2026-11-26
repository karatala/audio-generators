import type { YmfmDriver } from "./ymfm-driver";

export interface GeneratorChannelState { gain: number; pan: number; cents: number; bend: number; bendRange: number; sustain: boolean; muted: boolean; }
type Voice<GainEnvelope> = { handle: number; channel: number; pitch: number; velocity: number; held: boolean; released: boolean; lastPitch: number; quiet: number; previous: number; filtered: number; gainEnvelope?: GainEnvelope };

export class YmfmSynth<GainEnvelope> {
  private readonly voices = new Map<number, Voice<GainEnvelope>>();
  private readonly noteBends = new Map<string, number>();
  private readonly buffer = new Float32Array(8192);
  private sequence = 0;
  constructor(private readonly driver: YmfmDriver, private readonly chip: "ym2612" | "opl3", private readonly sampleRate: number, private readonly channelState: (channel: number) => GeneratorChannelState, private readonly gainAt: (envelope: GainEnvelope, position: number) => number) {}
  get voiceCount() { return this.voices.size; }
  private write(voice: Voice<GainEnvelope>, address: number, value: number) { this.driver.write(voice.handle, address, value); }
  private tune(voice: Voice<GainEnvelope>, cents: number, on: boolean) {
    const frequency = 440 * 2 ** ((voice.pitch - 69 + cents / 100) / 12);
    const opl = this.chip === "opl3";
    const nativeRate = opl ? Math.floor(14318180 / 288) : Math.floor(7670454 / 144);
    let multiple = 1, block = 0, number = frequency * 1048576 / nativeRate * (opl ? 1 : 2);
    while (number > (opl ? 1023 : 2047) && block < 7) { number /= 2; block++; }
    while (number > (opl ? 1023 : 2047) && multiple < 8) { number /= 2; multiple *= 2; }
    number = Math.max(1, Math.min(opl ? 1023 : 2047, Math.round(number)));
    if (opl) {
      for (const offset of [0, 3]) this.write(voice, 0x20 + offset, 0x20 | multiple);
      this.write(voice, 0xa0, number & 255); this.write(voice, 0xb0, (block << 2) | (number >> 8) | (on ? 0x20 : 0));
    } else {
      for (const offset of [0, 4, 8, 12]) this.write(voice, 0x30 + offset, multiple);
      this.write(voice, 0xa4, (block << 3) | (number >> 8)); this.write(voice, 0xa0, number & 255);
      if (on) this.write(voice, 0x28, 0xf0);
    }
    voice.lastPitch = cents;
  }
  noteOn(channel: number, pitch: number, velocity: number, gainEnvelope?: GainEnvelope) {
    const handle = this.driver.create(this.chip === "ym2612" ? 1 : 2, this.sampleRate);
    const voice: Voice<GainEnvelope> = { handle, channel, pitch, velocity: velocity / 127, held: true, released: false, lastPitch: NaN, quiet: 0, previous: 0, filtered: 0, gainEnvelope };
    try {
      if (this.chip === "opl3") {
        this.write(voice, 0x105, 1); this.write(voice, 0xc0, 0x30);
        for (const offset of [0, 3]) { this.write(voice, 0x40 + offset, offset ? 0 : 28); this.write(voice, 0x60 + offset, 0xf4); this.write(voice, 0x80 + offset, 0x26); this.write(voice, 0xe0 + offset, 0); }
      } else {
        this.write(voice, 0xb0, 4); this.write(voice, 0xb4, 0xc0);
        for (const offset of [0, 4, 8, 12]) { this.write(voice, 0x40 + offset, offset < 8 ? 40 : 8); this.write(voice, 0x50 + offset, 31); this.write(voice, 0x60 + offset, 8); this.write(voice, 0x70 + offset, 0); this.write(voice, 0x80 + offset, 0x28); }
      }
      this.tune(voice, this.channelState(channel).cents, true);
      const attack = ++this.sequence; this.voices.set(attack, voice); return attack;
    } catch (error) { this.driver.destroy(handle); throw error; }
  }
  noteOff(attack: number) { const voice = this.voices.get(attack); if (voice) voice.held = false; }
  noteBend(channel: number, pitch: number, value: number) { this.noteBends.set(`${channel}:${pitch}`, value); }
  controller(channel: number, controller: number) {
    if (controller === 120) { for (const [attack, voice] of this.voices) if (voice.channel === channel) { this.driver.destroy(voice.handle); this.voices.delete(attack); } }
    else if (controller === 123) { for (const voice of this.voices.values()) if (voice.channel === channel) voice.held = false; }
    if (controller === 121 || controller === 120) for (const key of this.noteBends.keys()) if (key.startsWith(`${channel}:`)) this.noteBends.delete(key);
  }
  render(left: Float32Array, right: Float32Array, offset: number, frames: number, tick: () => number) {
    const position = tick();
    for (const [attack, voice] of this.voices) {
      const state = this.channelState(voice.channel);
      if (!voice.held && !state.sustain && !voice.released) {
        if (this.chip === "opl3") this.tune(voice, voice.lastPitch, false); else this.write(voice, 0x28, 0);
        voice.released = true;
      }
      const noteBend = this.noteBends.get(`${voice.channel}:${voice.pitch}`);
      const cents = state.cents + (noteBend ?? state.bend) * state.bendRange * 100;
      if (voice.lastPitch !== cents) this.tune(voice, cents, this.chip === "opl3" && !voice.released);
      this.driver.render(voice.handle, this.buffer, frames);
      const gain = state.muted ? 0 : state.gain * voice.velocity * (voice.gainEnvelope === undefined ? 1 : this.gainAt(voice.gainEnvelope, position)) * 0.25;
      const pan = Math.max(-1, Math.min(1, state.pan));
      const leftGain = gain * Math.cos((pan + 1) * Math.PI / 4), rightGain = gain * Math.sin((pan + 1) * Math.PI / 4);
      for (let idx = 0; idx < frames; idx++) {
        const sample = (this.buffer[idx * 2] + this.buffer[idx * 2 + 1]) * 0.5;
        const filtered = sample - voice.previous + 0.995 * voice.filtered;
        voice.previous = sample; voice.filtered = filtered;
        voice.quiet = voice.released && Math.abs(filtered) < 0.000001 ? voice.quiet + 1 : 0;
        left[offset + idx] += filtered * leftGain; right[offset + idx] += filtered * rightGain;
      }
      if (voice.quiet >= 2048) { this.driver.destroy(voice.handle); this.voices.delete(attack); }
    }
  }
  stopAll(immediate: boolean) { if (!immediate) { for (const voice of this.voices.values()) voice.held = false; return; } for (const voice of this.voices.values()) this.driver.destroy(voice.handle); this.voices.clear(); this.noteBends.clear(); }
}
