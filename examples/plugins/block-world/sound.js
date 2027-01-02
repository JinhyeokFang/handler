export function createSound() {
  let context = null;
  const play = (from, to, seconds, loud) => {
    context ??= new AudioContext();
    const start = context.currentTime;
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.type = "triangle";
    tone.frequency.setValueAtTime(from, start);
    tone.frequency.exponentialRampToValueAtTime(to, start + seconds);
    volume.gain.setValueAtTime(loud, start);
    volume.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
    tone.connect(volume).connect(context.destination);
    tone.start(start);
    tone.stop(start + seconds);
  };
  return {
    dig: () => play(190, 60, 0.12, 0.12),
    place: () => play(120, 230, 0.08, 0.1),
    dispose: () => void context?.close(),
  };
}
