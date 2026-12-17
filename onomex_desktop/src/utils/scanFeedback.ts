/**
 * Audio feedback for barcode scanning in POS/KOT workflow.
 * Uses Web Audio API oscillator synthesis so no external audio files are needed.
 */
export function playScanBeep(success: boolean = true) {
  try {
    const win = window as Window & { webkitAudioContext?: typeof AudioContext }
    const AudioContextClass = window.AudioContext || win.webkitAudioContext
    if (!AudioContextClass) return
    const ctx = new AudioContextClass()

    const osc = ctx.createOscillator()
    const gain = ctx.createGain()

    osc.connect(gain)
    gain.connect(ctx.destination)

    const now = ctx.currentTime

    if (success) {
      // Pleasant rising high-pitch POS confirmation chime: ~988Hz -> 1318Hz
      osc.type = 'sine'
      osc.frequency.setValueAtTime(987.77, now) // B5
      osc.frequency.exponentialRampToValueAtTime(1318.51, now + 0.08) // E6
      gain.gain.setValueAtTime(0.2, now)
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.14)
      osc.start(now)
      osc.stop(now + 0.14)
    } else {
      // Low double buzz for not found / error
      osc.type = 'sawtooth'
      osc.frequency.setValueAtTime(180, now)
      gain.gain.setValueAtTime(0.25, now)
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.22)
      osc.start(now)
      osc.stop(now + 0.22)
    }
  } catch {
    // Graceful fallback if Web Audio is blocked or unsupported
  }
}
