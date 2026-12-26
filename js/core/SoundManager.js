/**
 * SoundManager — tiny zero-asset WebAudio UI sound engine.
 * The AudioContext is created lazily on the first gesture to satisfy mobile
 * autoplay policies. No external files, no dependencies.
 */
const SOUND_PATTERNS = {
  click: [{ freq: 420, duration: 0.045, type: 'square', gain: 0.035 }],
  select: [{ freq: 620, duration: 0.06, type: 'triangle', gain: 0.04 }],
  lock: [
    { freq: 520, duration: 0.07, type: 'square', gain: 0.035 },
    { freq: 780, duration: 0.09, type: 'triangle', gain: 0.04, delay: 0.06 },
  ],
  curtain: [
    { freq: 300, duration: 0.08, type: 'sine', gain: 0.04 },
    { freq: 240, duration: 0.12, type: 'sine', gain: 0.035, delay: 0.08 },
  ],
  reveal: [
    { freq: 440, duration: 0.08, type: 'triangle', gain: 0.04 },
    { freq: 660, duration: 0.1, type: 'triangle', gain: 0.04, delay: 0.08 },
  ],
  win: [
    { freq: 523, duration: 0.1, type: 'square', gain: 0.04 },
    { freq: 659, duration: 0.1, type: 'square', gain: 0.04, delay: 0.1 },
    { freq: 784, duration: 0.22, type: 'square', gain: 0.045, delay: 0.2 },
  ],
  error: [
    { freq: 180, duration: 0.12, type: 'sawtooth', gain: 0.03 },
    { freq: 130, duration: 0.16, type: 'sawtooth', gain: 0.03, delay: 0.1 },
  ],
};

export class SoundManager {
  constructor(enabled = true) {
    this.enabled = Boolean(enabled);
    this._context = null;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled && this._context?.state === 'running') {
      this._context.suspend().catch(() => {});
    }
    return this.enabled;
  }

  toggle() {
    return this.setEnabled(!this.enabled);
  }

  /** Call from a user gesture if you want sounds to be available immediately. */
  unlock() {
    this._ensureContext();
    if (this._context?.state === 'suspended') {
      this._context.resume().catch(() => {});
    }
  }

  play(name = 'click') {
    if (!this.enabled) return;
    const pattern = SOUND_PATTERNS[name];
    if (!pattern) return;

    const context = this._ensureContext();
    if (!context) return;
    if (context.state === 'suspended') context.resume().catch(() => {});

    const start = context.currentTime + 0.005;
    for (const note of pattern) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const noteStart = start + (note.delay || 0);
      const noteEnd = noteStart + note.duration;

      oscillator.type = note.type || 'sine';
      oscillator.frequency.setValueAtTime(note.freq, noteStart);
      gain.gain.setValueAtTime(0.0001, noteStart);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, note.gain), noteStart + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteEnd);

      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(noteStart);
      oscillator.stop(noteEnd + 0.02);
    }
  }

  dispose() {
    if (this._context) {
      this._context.close().catch(() => {});
      this._context = null;
    }
  }

  _ensureContext() {
    if (this._context) return this._context;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      this._context = new AudioCtor();
    } catch (error) {
      console.warn('[SoundManager] WebAudio unavailable.', error);
      this._context = null;
    }
    return this._context;
  }
}
