"""Build the original rain stem, or the expanded library with --library."""
import argparse
import hashlib
import os
import subprocess
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "audio-source" / "amb-rain-loop-2.ogg"
EXPECTED = "daeb4eec29dbd488b69a4191986562dbb371c9be6303f0cfb8f1db5a7b871fc5"
RATE, SECONDS = 24_000, 128
FFMPEG = os.environ.get("SLEEP_SOUNDS_FFMPEG", "ffmpeg")
RECORDINGS = {
    # Source file, SHA-256, duration, overlap, trim, target RMS, replay speed.
    "ocean": ("ocean-waves-rmutt.mp3", "96cf54a0aee5af8d8a05c7acec7668721205c153ee5cd272b5387da906bc4eea",
              64, 2.5, 0.25, 0.10, 1),
    "fireplace": ("fireplace-nomadape.mp3", "75c29c436bb6ae70ca324602e7747a7cbcebf18b6a088ed93c331ce890c1c28b",
                  64, 2.5, 0.30, 0.11, 1),
    "stream": ("forest-stream-kvgarlic.mp3", "3e62b56b78a6db4683e63c3672879141c153f0324815798265d9db7adf1406b1",
               64, 2.0, 2.50, 0.118, 1),
    "airplane": ("airplane-ryankingart.mp3", "35108522839917eb4fe6b2f52869133f69052c2b19ad5d64114978c6848cd545",
                 64, 3.0, 1.0, 0.13, 1),
    # Fit four periods of the rail-joint pattern into 16 seconds without cutting a beat.
    "train": ("train-kaylerustone.mp3", "651f31394b3a3a78c2b1adb50dc386fa82130ac048f4e92f1936621367eccee0",
              16, 0.06, 0.0, 0.09, 17.54 / 16),
    "coffee-shop": ("coffee-shop-awenaudio.mp3", "b9ac2765ae67dba69a579babf01fa6773e907278f0c1c588bffb7eb81906278b",
                    64, 3.5, 20.5, 0.085, 1),
    # Skip the source's artificial fade-in at 0..2.5s.
    "thunder": ("thunder-trp.mp3", "9fef0328de54f0555625235c2a8cc6a76f90f90a8c57df6e9be2f07bda591afe",
                64, 3.0, 3.0, 0.10, 1),
    "jungle": ("jungle-sethlind.mp3", "a39db9e3fed297e7fdda099de738fbcfa3e62bb200c38bd3bcd1c5b816efd6ea",
               64, 3.0, 16.0, 0.11, 1),
}


def decode(path, expected, speed=1):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f"{path.name} does not match AUDIO-CREDITS.md")
    command = [FFMPEG, "-v", "error", "-i", str(path)]
    if speed != 1:
        command.extend(["-af", f"aresample={RATE},asetrate={round(RATE * speed)}"])
    raw = subprocess.check_output(command + ["-ar", str(RATE), "-ac", "2", "-f", "f32le", "-"])
    return np.frombuffer(raw, "<f4").reshape(-1, 2)


def circular_level(track, window_seconds=12.0, min_gain=0.72, max_gain=1.45):
    """Smoothly level multi-second loudness drift while preserving short transients."""
    block = RATE // 4
    nblocks = len(track) // block
    blk_rms = np.sqrt(np.mean(track[:nblocks * block].reshape(nblocks, block, 2) ** 2, axis=(1, 2)))
    sigma = (window_seconds * 4) / 3.0
    half = int(round(sigma * 3))
    t = np.arange(-half, half + 1, dtype=np.float64)
    kernel = np.exp(-0.5 * (t / sigma) ** 2)
    kernel /= kernel.sum()
    padded = np.concatenate([blk_rms[-half:], blk_rms, blk_rms[:half]])
    smooth_rms = np.convolve(padded, kernel, mode="valid")[:nblocks]
    target = float(np.median(smooth_rms))
    gain_blk = np.clip(target / np.maximum(smooth_rms, 1e-6), min_gain, max_gain)
    xs = np.linspace(0, nblocks, len(track), endpoint=False)
    i0 = np.floor(xs).astype(np.int64) % nblocks
    i1 = (i0 + 1) % nblocks
    frac = (xs - np.floor(xs))[:, None]
    gain = gain_blk[i0, None] * (1.0 - frac) + gain_blk[i1, None] * frac
    return track * gain


def crossfade_segments(segments, fade):
    """Join segments into a seamless circular loop using equal-power crossfades."""
    angle = np.linspace(0, np.pi / 2, fade, endpoint=False)[:, None]
    parts = []
    for idx, cur in enumerate(segments):
        nxt = segments[(idx + 1) % len(segments)]
        body = cur[fade:].copy()
        body[-fade:] = cur[-fade:] * np.cos(angle) + nxt[:fade] * np.sin(angle)
        parts.append(body)
    return np.concatenate(parts, axis=0)


def encode_ogg(name):
    wav_path = ROOT / "dist" / f"{name}.wav"
    ogg_dir = ROOT / "mobile" / "audio"
    ogg_dir.mkdir(parents=True, exist_ok=True)
    ogg_path = ogg_dir / f"{name}.ogg"
    subprocess.check_call([
        FFMPEG, "-y", "-v", "error", "-i", str(wav_path),
        "-c:a", "libvorbis", "-q:a", "3", str(ogg_path),
    ])


def write_wave(name, track, target_rms, export_ogg=True):
    rms, peak = np.sqrt(np.mean(track ** 2)), np.max(np.abs(track))
    if not 0 < rms <= peak:
        raise ValueError(f"{name} is silent or invalid")
    track = track * min(target_rms / rms, 0.75 / peak)
    pcm = np.rint(track * 32767).astype("<i2")
    with wave.open(str(ROOT / "dist" / f"{name}.wav"), "wb") as out:
        out.setparams((2, 2, RATE, len(track), "NONE", "not compressed"))
        out.writeframes(pcm.tobytes())
    if export_ogg:
        encode_ogg(name)


def rain(export_ogg=True):
    field = decode(SOURCE, EXPECTED)
    if len(field) != RATE * 37:
        raise ValueError("Unexpected source loop length")

    # Skip the source's baked-in 0..3s crossfade dip (-2.6 dB) and stitch four
    # clean 34s passes with 2s equal-power crossfades (4 * 32s = 128s exact).
    clean = field[3 * RATE : 37 * RATE].copy()
    clean -= np.mean(clean, axis=0)
    track = crossfade_segments([clean, clean[:, ::-1], clean, clean[:, ::-1]], 2 * RATE)
    write_wave("rain", track, 0.064, export_ogg=export_ogg)


def build_stream(field):
    # forest-stream-kvgarlic.mp3 has a -10.9 dB fade-in at 0..2s, a -2.4 dB crossfade dip
    # at 32..34s, and a -6.5 dB fade-out at 64.5..65.9s. Stitch three clean fade-free
    # windows from 2.5..30.5s (22s + 21s + 21s = 64s) with 2s equal-power crossfades.
    segments = [
        field[round(2.5 * RATE) : round(26.5 * RATE)].copy(),
        field[round(7.5 * RATE) : round(30.5 * RATE), ::-1].copy(),
        field[round(4.5 * RATE) : round(27.5 * RATE)].copy(),
    ]
    track = crossfade_segments(segments, 2 * RATE)
    track -= np.mean(track, axis=0)
    return track


def library(only=None, export_ogg=True):
    for name, (file, digest, seconds, overlap_seconds, trim_seconds, target, speed) in RECORDINGS.items():
        if only and name not in only:
            continue
        length = seconds * RATE
        field = decode(ROOT / "audio-source" / file, digest, speed)
        if name == "stream":
            track = build_stream(field)
        else:
            fade, trim = round(overlap_seconds * RATE), round(trim_seconds * RATE)
            raw = field[trim:trim + length + fade].copy()
            if len(raw) != length + fade:
                raise ValueError(f"{name} source is too short")
            raw -= np.mean(raw, axis=0)
            if name in ("ocean", "fireplace", "train", "coffee-shop", "thunder", "jungle"):
                # Soften loud transients while keeping the room tone and rhythmic sounds.
                ceiling = 4 * np.sqrt(np.mean(raw ** 2))
                raw = ceiling * np.tanh(raw / ceiling)
            track = raw[fade:].copy()
            angle = np.linspace(0, np.pi / 2, fade, endpoint=False)[:, None]
            track[-fade:] = raw[length:] * np.cos(angle) + raw[:fade] * np.sin(angle)
            if name == "fireplace":
                # Level the recording's slow -4.5 dB fade-out over its second half while keeping crackles intact.
                track = circular_level(track, window_seconds=12.0)
        write_wave(name, track, target, export_ogg=export_ogg)

    if only and not ({"brown", "white"} & only):
        return
    frames = 32 * RATE
    frequencies = np.fft.rfftfreq(frames, 1 / RATE)
    for name, seed, target in (("brown", 635, 0.15), ("white", 53719, 0.10)):
        if only and name not in only:
            continue
        samples = np.random.default_rng(seed).standard_normal((frames, 2))
        spectrum = np.fft.rfft(samples, axis=0)
        response = 1 / np.sqrt(1 + (frequencies / 8_000) ** 8)
        if name == "brown":
            # The 55 Hz knee keeps very low frequencies from dominating the mix.
            response /= np.sqrt(1 + (frequencies / 55) ** 2)
        response[0] = 0
        track = np.fft.irfft(spectrum * response[:, None], n=frames, axis=0)
        write_wave(name, track, target, export_ogg=export_ogg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", action="store_true", help="build the additional recordings and brown and white noise")
    parser.add_argument("--only", nargs="+", help="only rebuild specific stem names")
    parser.add_argument("--no-ogg", action="store_true", help="skip exporting mobile/audio/*.ogg")
    args = parser.parse_args()
    export_ogg = not args.no_ogg
    if args.only:
        only = set(args.only)
        if "rain" in only:
            rain(export_ogg=export_ogg)
        library(only=only - {"rain"}, export_ogg=export_ogg)
    elif args.library:
        library(export_ogg=export_ogg)
    else:
        rain(export_ogg=export_ogg)
