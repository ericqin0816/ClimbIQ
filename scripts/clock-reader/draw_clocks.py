"""Draw seven-segment clocks the way they look in climbing videos, with their digits as labels.

    python draw_clocks.py DATA NAME COUNT SEED
"""
import glob
import io
import os
import random
import sys
from multiprocessing import Pool

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HEIGHT, WIDTH = 24, 112  # STRIP_HEIGHT and STRIP_WIDTH in cropClock.ts
WORKERS = 6
SEGMENTS = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg'}
FONTS = ["arial.ttf", "arialbd.ttf", "impact.ttf", "verdana.ttf", "calibrib.ttf", "tahoma.ttf", "consola.ttf", "georgia.ttf", "segoeui.ttf", "trebucbd.ttf"]
backgrounds = None
rnd, uni = random.random, random.uniform


def clock_text():
    """Times as wall clocks write them, and loose digits so that nothing is learnt about which times are likely."""
    pool = '01174' if rnd() < .25 else '0123456789'  # narrow digits are the hard ones
    digits = lambda n: ''.join(random.choice(pool) for _ in range(n))
    short = random.choice('456789') if rnd() < .6 else digits(1)
    long = digits(1) + short if rnd() < .25 else '0' + short if rnd() < .5 else str(random.randint(10, 59))
    r = rnd()
    if r < .22: return f'{short}.{digits(2)}'
    if r < .36: return f'{long}.{digits(2)}'
    if r < .44: return f'{long}:{digits(2)}'
    if r < .58: return f'0:{long}.{digits(random.choice([2, 2, 3, 1]))}'
    if r < .66: return f'00:{long}.{digits(random.choice([2, 3, 1]))}'
    if r < .72: return f'0:{long}:{digits(2)}'
    if r < .80: return f'{short}.{digits(random.choice([1, 3]))}'
    if r < .86: return f'{long}{random.choice(".:")}{digits(random.choice([1, 3]))}'
    if r < .94: return digits(random.randint(1, 5))
    return digits(2)


def segment(name, w, h, t, g):
    """Corners of one segment of a digit w by h, t thick, with a gap g at its ends."""
    across = lambda y: [(t * .5 + g, y), (t + g, y - t / 2), (w - t - g, y - t / 2), (w - t * .5 - g, y), (w - t - g, y + t / 2), (t + g, y + t / 2)]
    down = lambda x, y0, y1: [(x, y0 + t * .5 + g), (x + t / 2, y0 + t + g), (x + t / 2, y1 - t - g), (x, y1 - t * .5 - g), (x - t / 2, y1 - t - g), (x - t / 2, y0 + t + g)]
    return {'a': lambda: across(t / 2), 'g': lambda: across(h / 2), 'd': lambda: across(h - t / 2), 'f': lambda: down(t / 2, 0, h / 2),
            'b': lambda: down(w - t / 2, 0, h / 2), 'e': lambda: down(t / 2, h / 2, h), 'c': lambda: down(w - t / 2, h / 2, h)}[name]()


def light_colour():
    r = rnd()
    if r < .62: colour = [255, uni(0, 60), uni(0, 60)]
    elif r < .8: colour = [255, uni(80, 170), uni(0, 60)]
    elif r < .92: colour = [255, uni(200, 255), uni(60, 255)]
    else: colour = [uni(0, 120), 255, uni(40, 180)]
    return np.array(colour) * uni(.35, 1)


def sample():
    """One strip as cropClock makes it: two planes, how many columns are used, and what it says. None when it does not fit."""
    h = 64.0
    text, words = clock_text(), rnd() < .06
    w = h * uni(.44, .72)
    t = h * (uni(.09, .2) if rnd() < .75 else uni(.18, .27))
    g, slant = h * uni(-.03, .02), uni(0, .26) if rnd() < .7 else 0
    space = h * (uni(.05, .36) if rnd() < .85 else uni(.3, .6))
    dot, dots_lit, dot_shift = h * uni(.10, .24), rnd() < .9, uni(0, .8)
    x, items = 0, []
    for letter in text:
        if letter in '.:':
            if dots_lit: items.append((letter, x + space * (dot_shift - .5)))
            x += dot * .9
        else:
            items.append((letter, x))
            x += w + space
    label = ''.join(letter for letter in text if dots_lit or letter not in '.:')
    left, right = [h * (uni(.12, .8) if rnd() < .8 else uni(.5, 3)) for _ in range(2)]
    above, below = [h * (uni(.03, .5) if rnd() < .75 else uni(.3, 1.1)) for _ in range(2)]
    wide, tall = int(x - space + slant * h + left + right), int(h + above + below)

    lit, unlit = Image.new('L', (wide, tall)), Image.new('L', (wide, tall))
    on, off = ImageDraw.Draw(lit), ImageDraw.Draw(unlit)
    place = lambda px, py, x: (left + x + px + slant * (h - py), above + py)
    if words:  # writing on a wall is not a clock
        font = ImageFont.truetype(random.choice(FONTS), int(h * uni(.9, 1.25)))
        on.text((left, above - h * .2), ''.join(random.choice('ABCDEFGHIKLMNOPRSTUVWXYZabdeghiknorstu0123456789 ') for _ in range(random.randint(2, 9))), fill=255, font=font)
        label = ''
    else:
        for letter, x in items:
            if letter in '.:':
                for y in [h - dot * uni(.8, 1.1)] if letter == '.' else [h * .28, h * .68]:
                    corner = place(0, y, x)
                    on.ellipse([*corner, *(np.array(corner) + dot)], fill=255)
            else:
                for name in 'abcdefg':
                    (on if name in SEGMENTS[letter] else off).polygon([place(px, py, x) for px, py in segment(name, w, h, t, g)], fill=255)
    lit_part, unlit_part = [np.asarray(image, np.float32)[..., None] / 255 for image in (lit, unlit)]

    colour, shape = light_colour(), lit_part.shape
    case = np.ones((*shape[:2], 3), np.float32) * (uni(0, 45) if rnd() < .72 else uni(45, 170)) * np.random.uniform(.8, 1.2, 3) + np.linspace(-1, 1, shape[1])[None, :, None] * uni(-20, 20)
    if rnd() < .45:  # the edge of the case, with something bright or coloured outside
        outside = np.random.uniform(20, 240) * np.random.uniform(.6, 1.2, 3)
        if rnd() < .5: case[:int(above * uni(0, .8))] = outside
        if rnd() < .5: case[shape[0] - int(below * uni(0, .8)):] = outside
        if rnd() < .4: case[:, :int(left * uni(0, .8))] = outside
        if rnd() < .4: case[:, shape[1] - int(right * uni(0, .8)):] = outside
    if rnd() < .6:  # hanging in front of something real
        real = np.array(Image.fromarray(backgrounds[random.randrange(len(backgrounds))]).resize((shape[1], shape[0]), Image.BILINEAR), np.float32)
        if rnd() < .75:
            x0, x1 = int(left - h * uni(.08, .6)), int(shape[1] - right + h * uni(.08, .6))
            y0, y1 = int(above - h * uni(.05, .45)), int(shape[0] - below + h * uni(.05, .45))
            inside = np.s_[max(0, y0):max(0, y1), max(0, x0):max(0, x1)]
            real[inside] = case[inside]
        elif rnd() < .6: real *= uni(.2, .6)
        case = real
    ghost = uni(0, .22) if rnd() < .4 else 0
    image = case * (1 - lit_part * uni(.8, 1)) + colour * lit_part * uni(.8, 1.1) + colour * unlit_part * ghost
    if rnd() < .6:  # glare
        glow = np.asarray(lit.filter(ImageFilter.GaussianBlur(h * uni(.04, .3))), np.float32)[..., None] / 255
        image = image + glow * (colour * .7 + 60) * uni(.2, 1.6)
    if rnd() < .25: image = image * uni(.4, .8) + uni(60, 150)  # haze
    image = Image.fromarray(np.clip(image, 0, 255).astype(np.uint8))
    if rnd() < .2:  # a rope in front
        a = uni(0, wide)
        ImageDraw.Draw(image).line([a, 0, a + uni(-40, 40), tall], fill=tuple(int(v) for v in np.random.uniform(20, 230, 3)), width=random.randint(2, 7))
    off_by = lambda: random.gauss(0, .05 * h)
    image = image.transform((wide, tall), Image.QUAD, [off_by(), off_by(), off_by(), tall + off_by(), wide + off_by(), tall + off_by(), wide + off_by(), off_by()], Image.BILINEAR)
    if rnd() < .35:  # a shaking camera
        length, axis, pixels = int(uni(3, h * .28)), 1 if rnd() < .6 else 0, np.asarray(image, np.float32)
        image = Image.fromarray(np.clip(sum(np.roll(pixels, s - length // 2, axis) for s in range(length)) / length, 0, 255).astype(np.uint8))

    # As small as it is in a video, with the video's noise and blocks.
    shrink = (uni(6.5, 30) if rnd() < .85 else 45) / h
    image = image.filter(ImageFilter.GaussianBlur(uni(0, .9) * max(1, 1 / shrink / 2.2)))
    image = image.resize((max(6, int(wide * shrink)), max(6, int(tall * shrink))), Image.BOX if rnd() < .7 else Image.BICUBIC)
    image = Image.fromarray(np.clip(np.asarray(image, np.float32) + np.random.normal(0, uni(0, 9), (image.height, image.width, 1)), 0, 255).astype(np.uint8))
    if rnd() < .8:
        file = io.BytesIO()
        image.save(file, 'JPEG', quality=random.randint(18, 92))
        image = Image.open(file)

    if wide / (tall / HEIGHT) > WIDTH * 1.15: return None
    columns = min(WIDTH, max(16, round(wide / (tall / HEIGHT))))
    pixels = np.asarray(image.resize((columns, HEIGHT), Image.BILINEAR), np.float32)
    strip = np.zeros((2, HEIGHT, WIDTH), np.uint8)
    for at, plane in enumerate([pixels @ np.array([.4, .45, .15]), pixels @ np.array([1, -.6, -.4])]):
        low, high = plane.min(), plane.max()
        strip[at, :, :columns] = np.clip((plane - low) / max(24, high - low), 0, 1) * 255
    return strip, columns, label


def write(job):
    """Each worker writes its own files, so nothing piles up in memory."""
    global backgrounds
    folder, name, seed, count = job
    backgrounds = np.load(os.path.join(folder, 'backgrounds.npy'))
    random.seed(seed)
    np.random.seed(seed)
    done = 0
    with open(os.path.join(folder, f'{name}.{seed}.x'), 'wb') as strips, open(os.path.join(folder, f'{name}.{seed}.y'), 'w') as labels:
        while done < count:
            drawn = sample()
            if drawn is None: continue
            strips.write(drawn[0].tobytes())
            labels.write(f'{drawn[1]} {drawn[2]}\n')
            done += 1


if __name__ == '__main__':
    folder, name, count, seed = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    for old in glob.glob(os.path.join(folder, f'{name}.*.[xy]')): os.remove(old)
    with Pool(WORKERS) as pool: pool.map(write, [(folder, name, seed + at, count // WORKERS) for at in range(WORKERS)])
