"""Check the shipped PCM and OGG formats, levels, loop boundaries and noise spectra."""
from pathlib import Path
import os
import subprocess
import wave

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RATE = 24_000
FFMPEG = os.environ.get("SLEEP_SOUNDS_FFMPEG", "ffmpeg")
STEMS = {
    "rain": (128, 0.04, 2.0),
    "pink": (128, 0.04, 4),
    "ocean": (64, 0.01, 25),
    "fireplace": (64, 0.04, 6.0),
    "stream": (64, 0.04, 4.0),
    "brown": (32, 0.04, 4),
    "white": (32, 0.04, 4),
    "airplane": (64, 0.06, 4),
    "train": (16, 0.04, 8),
    "coffee-shop": (64, 0.03, 10),
    "thunder": (64, 0.01, 25),
    "jungle": (64, 0.03, 12),
}

for name, (seconds, minimum_rms, maximum_variation) in STEMS.items():
    with wave.open(str(ROOT / "dist" / f"{name}.wav")) as audio:
        assert (audio.getnchannels(), audio.getsampwidth(), audio.getframerate()) == (2, 2, RATE)
        assert audio.getnframes() == RATE * seconds
        x = np.frombuffer(audio.readframes(audio.getnframes()), "<i2").reshape(-1, 2) / 32768.0
    rms = np.sqrt(np.mean(x.reshape(-1, RATE, 2) ** 2, axis=(1, 2)))
    peak = float(np.max(np.abs(x)))
    assert peak < 0.85, (name, "peak exceeds mixer headroom bound")
    assert np.min(rms) > minimum_rms, (name, "quiet or silent block")
    variation = 20 * np.log10(rms.max() / rms.min())
    assert variation < maximum_variation, (name, variation)
    within = np.quantile(np.abs(np.diff(x, axis=0)), 0.999, axis=0)
    seam = np.abs(x[0] - x[-1])
    assert np.all(seam <= within), (name, seam, within)
    if name in ("brown", "white"):
        frequency = np.fft.rfftfreq(len(x), 1 / RATE)
        power = np.abs(np.fft.rfft(x[:, 0])) ** 2
        low = power[(frequency >= 100) & (frequency < 400)].mean()
        high = power[(frequency >= 2_000) & (frequency < 4_000)].mean()
        if name == "brown":
            assert low > 20 * high, (name, low / high)
        else:
            assert 0.8 < low / high < 1.3, (name, low / high)

    ogg_path = ROOT / "mobile" / "audio" / f"{name}.ogg"
    assert ogg_path.exists(), f"Missing mobile OGG stem: {ogg_path}"
    raw_ogg = subprocess.check_output([
        FFMPEG, "-v", "error", "-i", str(ogg_path), "-ar", str(RATE), "-ac", "2", "-f", "f32le", "-",
    ])
    ox = np.frombuffer(raw_ogg, "<f4").reshape(-1, 2)
    assert len(ox) == RATE * seconds, (name, "OGG frame count mismatch", len(ox), RATE * seconds)
    ogg_peak = float(np.max(np.abs(ox)))
    assert ogg_peak < 0.85, (name, "OGG peak exceeds mixer headroom bound", ogg_peak)
    ogg_rms = np.sqrt(np.mean(ox.reshape(-1, RATE, 2) ** 2, axis=(1, 2)))
    assert np.min(ogg_rms) > minimum_rms, (name, "OGG quiet or silent block")
    print(f"{name}: {seconds}s stereo, peak {peak:.3f} (ogg {ogg_peak:.3f}), 1s level range {variation:.2f} dB, seam within natural sample deltas")
