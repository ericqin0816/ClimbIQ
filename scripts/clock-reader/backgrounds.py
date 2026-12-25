"""Cut small patches out of videos that show no clock, to draw clocks on.

    python backgrounds.py DATA clip1.mp4 clip2.mp4 ...
"""
import json
import os
import random
import subprocess
import sys

import numpy as np

PATCHES_PER_CLIP, WIDE = 260, 1280


def patches(file):
    stream = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', file]))['streams'][0]
    tall = round(WIDE * stream['height'] / stream['width'] / 2) * 2
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-threads', '4', '-i', file, '-vf', f'fps=1.2,scale={WIDE}:{tall},format=rgb24', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
    frames = np.frombuffer(raw, np.uint8)
    frames = frames[:len(frames) // (WIDE * tall * 3) * WIDE * tall * 3].reshape(-1, tall, WIDE, 3)
    found = []
    for _ in range(PATCHES_PER_CLIP):
        wide = random.choice([64, 128, 256, 512])
        x, y = random.randrange(WIDE - wide + 1), random.randrange(tall - wide // 4 + 1)
        patch = frames[random.randrange(len(frames))][y:y + wide // 4, x:x + wide]
        if wide < 128: patch = np.repeat(np.repeat(patch, 2, 0), 2, 1)
        shrink = patch.shape[1] // 128
        found.append(patch.reshape(32, shrink, 128, shrink, 3).mean((1, 3)).astype(np.uint8))
    return found


if __name__ == '__main__':
    random.seed(1)
    np.save(os.path.join(sys.argv[1], 'backgrounds.npy'), np.stack([patch for file in sys.argv[2:] for patch in patches(file)]))
