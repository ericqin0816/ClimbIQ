# Clock reader training

`src/lib/wallClock/readerWeights.ts` holds two small networks that look at strips 24 pixels tall. The first is
quick and drops strips that hold no clock. The second is larger and reads the digits. These scripts made them. The
app never runs the scripts.

They learn from three things:

- **Drawn clocks**: random digits, colours, glare, blur, tilt and compression on background patches from climbing
  videos. A drawing that could not be read by anyone is thrown away.
- **Real clocks**: digits labelled in public climbing videos, listed in `benchmarks/wall-clock-digits.json`. Each
  is moved, tilted and blurred a little every time it is seen.
- **Strips that are no clock**, which the box finder cut from videos without one. They teach the networks when to
  say nothing.

The held-out clips in `benchmarks/other-walls-references.json` are never used here, and neither is any other clip
from their channels. Keep it that way, or the check below means nothing. The clips marked `tuned` are used.

Run from this folder, with Python 3.12, `torch`, `numpy` and `pillow`, and `ffmpeg` on the path.
`DATA` is any empty folder outside Git; it needs about 2 GB.

```sh
python backgrounds.py DATA clip1.mp4 clip2.mp4 …    # patches from videos without a clock
node other-strips.mjs DATA clip1.mp4 clip2.mp4 …    # what the box finder wrongly picks up in them
node real-strips.mjs DATA clip1.mp4 clip2.mp4 …     # labelled clocks, for the clips you have
python draw_clocks.py DATA train 260000 1           # drawn clocks to learn from
python draw_clocks.py DATA val 6000 900             # and to check with
python train.py DATA 14 small 8,16,24,32,32          # drops strips without a clock
python train.py DATA 28 big 24,48,72,72,96,96       # reads the digits
python export.py DATA/small.pt DATA/big.pt          # writes src/lib/wallClock/readerWeights.ts
```

Training both takes about 20 minutes on a desktop graphics card. Then check them on real recordings:
`node scripts/wall-clock-benchmark.mjs`.

The clips are other people's videos and stay out of Git, so a new run gives similar networks, not the same ones.
