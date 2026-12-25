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
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HEIGHT, WIDTH = 24, 112  # STRIP_HEIGHT and STRIP_WIDTH in cropClock.ts
WORKERS = 4
SEGMENTS = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg'}
FONTS = ["arial.ttf", "arialbd.ttf", "impact.ttf", "verdana.ttf", "calibrib.ttf", "tahoma.ttf", "consola.ttf", "georgia.ttf", "segoeui.ttf", "trebucbd.ttf"]
# Digits as television graphics and dot-matrix panels write them.
DIGIT_FONTS = ["arialbd.ttf", "bahnschrift.ttf", "tahomabd.ttf", "verdanab.ttf", "seguisb.ttf", "segoeuib.ttf", "calibrib.ttf", "consolab.ttf", "lucon.ttf", "trebucbd.ttf", "framd.ttf", "impact.ttf", "arial.ttf", "micross.ttf"]
# Writing that hangs or is printed next to clocks. Korean, Chinese and Japanese letters are full of strokes that look like a 1, 0 or 8.
WORD_FONTS = {'latin': [*FONTS, *DIGIT_FONTS, "ariblk.ttf", "ariali.ttf"], 'korean': ["malgun.ttf", "malgunbd.ttf"], 'chinese': ["msyh.ttc", "msyhbd.ttc", "simhei.ttf", "simsun.ttc"],
              'japanese': ["YuGothB.ttc", "YuGothM.ttc", "msgothic.ttc"]}
WORDS = """SPEED CLIMBING WORLD CUP FINAL FINALS SEMIFINAL QUALIFICATION RECORD Voie record Hommes Femmes MEN WOMEN START LANE SPORT TEAM START FINISH FALSE SCORE TIME LIVE REPORT
OLYMPIC SWEAT ROUTE HEAT RACE WINNER GOLD BASSA BASE BOULDER LEAD CLUB HALL DETIK SECONDS NATIONAL FEDERATION ASIA OPEN YOUTH JUNIOR SOLO BIG GOOD DOG SO SOS BOSS LOLO""".split()
backgrounds = None
rnd, uni = random.random, random.uniform


def clock_text():
    """Times as wall clocks write them, and loose digits so that nothing is learnt about which times are likely."""
    pool = '01174' if rnd() < .25 else '0123456789'  # narrow digits are the hard ones
    digits = lambda n: ''.join(random.choice(pool) for _ in range(n))
    short = random.choice('456789') if rnd() < .6 else digits(1)
    long = digits(1) + short if rnd() < .2 else '0' + short if rnd() < .5 else '1' + digits(1) if rnd() < .4 else str(random.randint(10, 59))  # a 1 in front is easily missed
    r = rnd()
    if r < .22: return f'{short}.{digits(2)}'
    if r < .36: return f'{long}.{digits(2)}'
    if r < .44: return f'{long}:{digits(2)}'
    if r < .58: return f'0:{long}.{digits(random.choice([2, 2, 3, 1]))}'
    if r < .66: return f'00:{long}.{digits(random.choice([2, 3, 1]))}'
    if r < .70: return f'0:{long}:{digits(2)}'
    if r < .74: return f'{long} {digits(2)}'  # the dots between them are off, or too weak to see
    if r < .80: return f'{short}.{digits(random.choice([1, 3]))}'
    if r < .86: return f'{long}{random.choice(".:")}{digits(random.choice([1, 3]))}'
    if r < .94: return digits(random.randint(1, 5))
    return digits(2)


def writing():
    """Words, names and counts such as 1/2, 31 / 31 and 100%: none of it is a clock. With the font it takes."""
    r = rnd()
    if r < .15: kind, text = 'latin', ''.join(random.choice('ABCDEFGHIKLMNOPRSTUVWXYZabdeghiknorstu ') for _ in range(random.randint(2, 9)))
    elif r < .40:
        kind, text = 'latin', random.choice(WORDS)
        if rnd() < .4: text = text.capitalize()
        if rnd() < .3: text += ' ' + random.choice(WORDS)
    elif r < .50: kind, text = 'latin', random.choice(['1/2', '1/4', '1/8', '1/16']) + random.choice(['', ' FINAL', ' FINALS', ' Final'])
    elif r < .56:
        whole = random.randint(3, 60)
        kind, text = 'latin', f'{whole if rnd() < .5 else random.randint(1, whole)}{random.choice(["/", " / "])}{whole}'
    elif r < .59: kind, text = 'latin', f'{random.choice([100, 100, random.randint(1, 99)])}%'
    else:
        kind = random.choice(['korean', 'korean', 'chinese', 'japanese'])
        first, last = {'korean': (0xac00, 0xd7a3), 'chinese': (0x4e00, 0x9000), 'japanese': (0x3041, 0x30fa)}[kind]
        common = '스피드클라이밍대회전국일반부여자남자강위전선수기록등반' if kind == 'korean' else '中国上海体育攀岩速度世界冠军男子女子決勝選手大会日本記録主办单位'
        text = ''.join(random.choice(common) if rnd() < .4 else chr(random.randint(first, last)) for _ in range(random.randint(1, 9)))
    return text, random.choice(WORD_FONTS[kind])


def segment(name, w, h, t, g, joined):
    """Corners of one segment of a digit w by h, t thick, with a gap g at its ends. Joined ones fill the corners of the digit, others end in a point."""
    if joined:
        g, half = max(0, g), h / 2
        points = {'a': [(g, 0), (w - g, 0), (w - t - g, t), (t + g, t)], 'f': [(0, g), (t, t + g), (t, half - t / 2 - g), (t / 2, half - g), (0, half - g)],
                  'g': [(t / 2 + g, half), (t + g, half - t / 2), (w - t - g, half - t / 2), (w - t / 2 - g, half), (w - t - g, half + t / 2), (t + g, half + t / 2)]}
        if name in points: return points[name]
        if name == 'b': return [(w - x, y) for x, y in points['f']]
        if name == 'd': return [(x, h - y) for x, y in points['a']]
        return [(x if name == 'e' else w - x, h - y) for x, y in points['f']]
    across = lambda y: [(t * .5 + g, y), (t + g, y - t / 2), (w - t - g, y - t / 2), (w - t * .5 - g, y), (w - t - g, y + t / 2), (t + g, y + t / 2)]
    down = lambda x, y0, y1: [(x, y0 + t * .5 + g), (x + t / 2, y0 + t + g), (x + t / 2, y1 - t - g), (x, y1 - t * .5 - g), (x - t / 2, y1 - t - g), (x - t / 2, y0 + t + g)]
    return {'a': lambda: across(t / 2), 'g': lambda: across(h / 2), 'd': lambda: across(h - t / 2), 'f': lambda: down(t / 2, 0, h / 2),
            'b': lambda: down(w - t / 2, 0, h / 2), 'e': lambda: down(t / 2, h / 2, h), 'c': lambda: down(w - t / 2, h / 2, h)}[name]()


def dotted(mask, pitch, size):
    """The same light, made of round lamps."""
    big, step = Image.new('L', mask.size), max(3, pitch)
    draw = ImageDraw.Draw(big)
    for row in range(int(mask.height / step) + 1):
        for column in range(int(mask.width / step) + 1):
            x, y = column * step, row * step
            draw.ellipse([x, y, x + step * size, y + step * size], fill=255)
    return ImageChops.multiply(mask, big)


def written(text, h, panel):
    """Digits in an ordinary font h tall, squeezed or stretched a little. On a panel they are made of a few coarse lamps."""
    font = ImageFont.truetype(random.choice(DIGIT_FONTS), 80)
    x0, y0, x1, y1 = font.getbbox('0')
    tall, room = y1 - y0, font.getlength(text)
    image = Image.new('L', (int(room) + 24, tall + 24))
    ImageDraw.Draw(image).text((12, 12 - y0), text, fill=255, font=font)
    image = image.crop((4, 6, image.width - 4, image.height - 6))
    scale = h / tall
    size = (max(8, int(image.width * scale * uni(.7, 1.15))), int(image.height * scale))
    if not panel: return image.resize(size, Image.BILINEAR)
    rows = random.randint(8, 16)
    coarse = image.resize((max(6, int(rows * size[0] / size[1])), rows), Image.BOX).point(lambda v: 255 if v > 105 else 0)
    return dotted(coarse.resize(size, Image.NEAREST), size[1] / rows, uni(.7, 1.1))


def light_colour():
    r = rnd()
    if r < .62: colour = [255, uni(0, 60), uni(0, 60)]
    elif r < .8: colour = [255, uni(80, 170), uni(0, 60)]
    elif r < .92: colour = [255, uni(200, 255), uni(60, 255)]
    else: colour = [uni(0, 120), 255, uni(40, 180)]
    return np.array(colour) * uni(.35, 1)


def clearness(strip, light):
    """0-1: how well the light can still be seen in either plane, around the digits."""
    rows, columns = np.where(light > 90)
    if not len(rows): return 0
    around = np.s_[max(0, rows.min() - 3):rows.max() + 4, max(0, columns.min() - 3):columns.max() + 4]
    return max(abs(np.corrcoef(plane[around].ravel(), light[around].ravel())[0, 1]) if plane[around].std() > 1 else 0 for plane in strip)


def sample():
    """One strip as cropClock makes it: two planes, how many columns are used, and what it says. None when it does not fit."""
    h = 48.0
    text, words = clock_text(), rnd() < .12
    style = rnd()
    lettering = None if words or style > .26 else written(text.replace(' ', ':'), h, style > .17)
    w = h * uni(.44, .72)
    t = h * (uni(.09, .2) if rnd() < .7 else uni(.18, .27) if rnd() < .75 else uni(.05, .09))
    joined = rnd() < .75
    g, slant = h * uni(-.03, .02), uni(0, .26) if rnd() < .7 else 0
    space = h * (uni(.05, .36) if rnd() < .85 else uni(.3, .6))
    apart = w * uni(.15, .75) if rnd() < .25 else 0  # two panels side by side, with the dots where they meet
    dot, dots_lit, dot_shift = h * uni(.10, .24), rnd() < .9, uni(0, .8)
    x, items = 0, []
    for letter in text:
        if letter == ' ': x += w * uni(.25, 1)
        elif letter in '.:':
            if dots_lit: items.append((letter, x + space * (dot_shift - .5) + apart / 2))
            x += dot * .9 + apart
        else:
            items.append((letter, x))
            x += w + space
    label = ''.join(letter for letter in text if dots_lit or letter not in '.:').replace(' ', '')
    side = lambda: h * (uni(-.06, .15) if rnd() < .2 else uni(.12, .8) if rnd() < .8 else uni(.5, 3))  # the box finder often cuts close
    left, right = side(), side()
    beside = None if words or lettering or rnd() > .08 else random.choice(['left', 'right'])  # the edge of the clock of the next lane
    if beside:
        between = h * uni(.3, .9)
        seen = between + w * uni(.1, .5)
        left, right = (seen, right) if beside == 'left' else (left, seen)
    above, below = [h * (uni(-.04, .5) if rnd() < .75 else uni(.3, 1.1)) for _ in range(2)]
    if lettering: x, slant, space, label = lettering.width, 0, 0, text.replace(' ', ':')
    if words:
        said, face = writing()
        font = ImageFont.truetype(face, 60)
        across = font.getbbox(said)
        font = ImageFont.truetype(face, max(12, min(150, int(60 * h * uni(.9, 1.1) / max(8, across[3] - across[1])))))
        words_box = font.getbbox(said)
        x, slant, space = words_box[2] - words_box[0], 0, 0
        if x > h * 5.2: x = h * uni(3, 5.2)  # the strip often ends in the middle of a word
    wide, tall = int(x - space + slant * h + left + right), int(h + above + below)

    lit, unlit = Image.new('L', (wide, tall)), Image.new('L', (wide, tall))
    on, off = ImageDraw.Draw(lit), ImageDraw.Draw(unlit)
    place = lambda px, py, x: (left + x + px + slant * (h - py), above + py)
    if lettering: lit.paste(lettering, (int(left), int(above - (lettering.height - h) / 2)))
    elif words:  # writing on a wall is not a clock
        on.text((left - words_box[0], above - words_box[1]), said, fill=255, font=font)
        if rnd() < .25: lit = lit.transform(lit.size, Image.AFFINE, (1, lean := uni(.05, .35), -lean * (above + h), 0, 1, 0), Image.BILINEAR)
        label = ''
    else:
        for letter, x in items:
            if letter in '.:':
                for y in [h - dot * uni(.8, 1.1)] if letter == '.' else [h * .28, h * .68]:
                    corner = place(0, y, x)
                    on.ellipse([*corner, *(np.array(corner) + dot)], fill=255)
            else:
                for name in 'abcdefg':
                    (on if name in SEGMENTS[letter] else off).polygon([place(px, py, x) for px, py in segment(name, w, h, t, g, joined)], fill=255)
        if beside:
            letter, at = random.choice('0123456789'), -between - w if beside == 'left' else x - space + between
            for name in SEGMENTS[letter]: on.polygon([place(px, py, at) for px, py in segment(name, w, h, t, g, joined)], fill=255)
        if rnd() < .1: lit = dotted(lit, t * uni(.55, 1), uni(.75, 1.05))
    lit_part, unlit_part = [np.asarray(image, np.float32)[..., None] / 255 for image in (lit, unlit)]

    colour, shape = light_colour(), lit_part.shape
    dark = not words and rnd() < .06  # dark digits on a light panel
    if dark: colour = np.random.uniform(0, 60, 3)
    case = np.ones((*shape[:2], 3), np.float32) * (uni(130, 240) if dark else uni(0, 45) if rnd() < .72 else uni(45, 170)) * np.random.uniform(.8, 1.2, 3) + np.linspace(-1, 1, shape[1])[None, :, None] * uni(-20, 20)
    if rnd() < .55:  # the edge of the case, with something bright or coloured outside
        outside = np.random.uniform(20, 240) * np.random.uniform(.6, 1.2, 3)
        if rnd() < .5: case[:int(above * uni(0, .8))] = outside
        if rnd() < .5: case[shape[0] - int(below * uni(0, .8)):] = outside
        if rnd() < .4: case[:, :int(left * uni(0, 1))] = outside
        if rnd() < .4: case[:, shape[1] - int(right * uni(0, 1)):] = outside
    if rnd() < .6:  # hanging in front of something real
        real = np.array(Image.fromarray(backgrounds[random.randrange(len(backgrounds))]).resize((shape[1], shape[0]), Image.BILINEAR), np.float32)
        if rnd() < .75:
            x0, x1 = int(left - h * uni(.08, .6)), int(shape[1] - right + h * uni(.08, .6))
            y0, y1 = int(above - h * uni(.05, .45)), int(shape[0] - below + h * uni(.05, .45))
            inside = np.s_[max(0, y0):max(0, y1), max(0, x0):max(0, x1)]
            real[inside] = case[inside]
        elif rnd() < .6: real *= uni(.2, .6)
        case = real
    ghost = uni(0, .22) if rnd() < .4 and not dark else 0
    image = case * (1 - lit_part * uni(.8, 1)) + colour * lit_part * uni(.8, 1.1) + colour * unlit_part * ghost
    if rnd() < .6 and not dark:  # glare
        glow = np.asarray(lit.filter(ImageFilter.GaussianBlur(h * uni(.04, .3))), np.float32)[..., None] / 255
        image = image + glow * (colour * .7 + 60) * uni(.2, 1.6)
    if rnd() < .25: image = image * uni(.4, .8) + uni(60, 150)  # haze
    image = Image.fromarray(np.clip(image, 0, 255).astype(np.uint8))
    if rnd() < .35:  # the rope or strap of the belay device, which hangs in front of many clocks
        strand = np.array([uni(150, 240), uni(130, 210), uni(10, 90)]) if rnd() < .5 else np.random.uniform(15, 235, 3)
        for _ in range(1 if rnd() < .75 else 2):
            a = uni(0, wide)
            ImageDraw.Draw(image).line([a, 0, a + uni(-25, 25), tall], fill=tuple(int(v) for v in strand), width=random.randint(2, 11))
    off_by = lambda: random.gauss(0, .05 * h)
    corners = [off_by(), off_by(), off_by(), tall + off_by(), wide + off_by(), tall + off_by(), wide + off_by(), off_by()]
    image, lit = [picture.transform((wide, tall), Image.QUAD, corners, Image.BILINEAR) for picture in (image, lit)]
    if rnd() < .35:  # a shaking camera
        length, axis, pixels = int(uni(3, h * .28)), 1 if rnd() < .6 else 0, np.asarray(image, np.float32)
        image = Image.fromarray(np.clip(sum(np.roll(pixels, s - length // 2, axis) for s in range(length)) / length, 0, 255).astype(np.uint8))

    # As small as it is in a video, with the video's noise and blocks.
    shrink = (uni(7, 30) if rnd() < .85 else 45) / h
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
    if label and clearness(strip[:, :, :columns], np.asarray(lit.resize((columns, HEIGHT), Image.BOX), np.float32)) < uni(.6, .78): return None  # nobody could read that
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
