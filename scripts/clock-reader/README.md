# Clock reader training

`src/lib/wallClock/readerWeights.ts` holds two very small networks (40,000 and 50,000 numbers) that read
seven-segment digits from a strip 24 pixels tall. These scripts made them. The app never runs them.

They learn from drawn clocks only: random digits, colours, glare, blur, tilt and compression, placed on
background patches from climbing videos. Strips that the box finder cut from videos **without** a clock teach
them when to say nothing. Real clocks are used only to check them, never to train them. The two were trained on
different drawings, and together they read more real clocks than either does.

Run from this folder, with Python 3.12, `torch`, `numpy` and `pillow`, and `ffmpeg` on the path.
`DATA` is any empty folder outside Git; it needs about 1 GB.

```sh
python backgrounds.py DATA clip1.mp4 clip2.mp4 …    # patches from videos without a clock
node other-strips.mjs DATA clip1.mp4 clip2.mp4 …    # what the box finder wrongly picks up in them
python draw_clocks.py DATA train 144000 1           # drawn clocks to learn from
python draw_clocks.py DATA val 6000 900             # and to check with
python train.py DATA 36 second                      # about 4 minutes on a desktop graphics card
python export.py DATA/first.pt DATA/second.pt       # writes src/lib/wallClock/readerWeights.ts
```

Then check it on real recordings: `node scripts/wall-clock-benchmark.mjs`.

The clips are other people's videos and stay out of Git, so a new run gives similar networks, not the same ones.
The first network used widths `12,24,36,48,48` and thinner drawn digits.
