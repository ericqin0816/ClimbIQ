# Clock reader training

`src/lib/wallClock/readerWeights.ts` holds two small networks that look at strips 24 pixels tall. The first is
quick and drops strips that hold no clock. The second is larger and reads the digits. These scripts made them. The
app never runs the scripts.

They learn from three things:

- **Drawn clocks**: random digits, colours, glare, blur, tilt and compression on background patches from climbing
  videos. A drawing that could not be read by anyone is thrown away.
- **Real clocks**: digits labelled in public videos, listed in `benchmarks/wall-clock-digits.json`. Most show
  climbing. Others show firefighter races, swimming, gym timers and more, as their clocks are built alike. Each strip
  is moved, tilted and blurred a little every time it is seen.
- **Strips that are no clock**, which the box finder cut from videos without one, and writing that an earlier reader
  took for digits. They teach the networks when to say nothing.

Few of the real clocks were read one by one. A running clock keeps pace with the video, so a line through the frames
that are easy to read tells what the blurred ones between them must show. Clocks that stand still were read by eye.

The held-out clips in `benchmarks/other-walls-references.json` are never used here, and neither is any other clip
from their channels. Keep it that way, or the check below means nothing. The clips whose `clockSet` is `tuned` or
`tuned-no-clock` are used. Once a held-out clip has helped to choose anything, mark it as tuned and find new ones.

Run from this folder, with Python 3.12, `torch`, `numpy` and `pillow`, and `ffmpeg` on the path.
`DATA` is any empty folder outside Git; it needs about 3 GB.

```sh
python backgrounds.py DATA clip1.mp4 clip2.mp4 …    # patches from videos without a clock
node other-strips.mjs DATA clip1.mp4 clip2.mp4 …    # what the box finder wrongly picks up in them
node real-strips.mjs DATA clip1.mp4 clip2.mp4 …     # labelled clocks, for the clips you have
python draw_clocks.py DATA train 400000 1           # drawn clocks to learn from
python draw_clocks.py DATA val 6000 900             # and to check with
python train.py DATA 14 small 8,16,24,32,32          # drops strips without a clock
python train.py DATA 28 big 32,64,96,96,128,128     # reads the digits
python export.py DATA/small.pt DATA/big.pt          # writes src/lib/wallClock/readerWeights.ts
```

Training both takes about 40 minutes on a desktop graphics card. Then check them on real recordings:
`node scripts/wall-clock-benchmark.mjs`.

`convolve.wat` is the inner loop of both networks, written for vector instructions. `node build-convolve.mjs` turns
it into the bytes in `src/lib/wallClock/convolve.ts`. Browsers without them run the same sums in plain JavaScript.

The clips are other people's videos and stay out of Git, so a new run gives similar networks, not the same ones.
