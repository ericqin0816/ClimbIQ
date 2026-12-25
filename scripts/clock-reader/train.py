"""Teach the clock reader from drawn clocks, from real ones when there are any, and from strips that are no clock.

    python train.py DATA EPOCHS NAME [WIDTHS]
"""
import glob
import os
import sys
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

CHARACTERS = '0123456789.:'
HEIGHT, WIDTH, LONGEST = 24, 112, 10
BATCH = 512
REAL_SHARE = .3  # real clocks seen for every drawn one


def block(inputs, outputs, kernel, padding):
    return nn.Sequential(nn.Conv2d(inputs, outputs, kernel, 1, padding, bias=False), nn.BatchNorm2d(outputs), nn.ReLU())


class Reader(nn.Module):
    """Two planes in, one guess per two columns out. Guess 0 means nothing is there. A sixth width adds one more look at the shapes."""

    def __init__(self, widths):
        super().__init__()
        a, b, c, *more, d, e = widths
        again = [block(c, more[0], 3, 1)] if more else []
        self.f = nn.Sequential(block(2, a, 3, 1), nn.MaxPool2d(2), block(a, b, 3, 1), nn.MaxPool2d((2, 1)), block(b, c, 3, 1), *again, nn.MaxPool2d((2, 1)),
                               block(more[0] if more else c, d, 3, (0, 1)), block(d, e, (1, 5), (0, 2)), nn.Conv2d(e, len(CHARACTERS) + 1, 1))

    def forward(self, strips):
        return self.f(strips)[:, :, 0].permute(2, 0, 1)


SIZE = 2 * HEIGHT * WIDTH


def drawn(folder, name):
    files = sorted(glob.glob(os.path.join(folder, f'{name}.*.x')))
    return files, 0, [line.rstrip('\n').split(' ', 1)[1] for file in files for line in open(file[:-1] + 'y')]


def others(folder):
    """Strips from other-strips.mjs: one byte with the columns used, then both planes."""
    return sorted(glob.glob(os.path.join(folder, 'other-*.bin'))), 1


def jolt(strips):
    """Real clocks are few, and drawn ones too alike: move, stretch, tilt, blur and dim each strip a little."""
    count = len(strips)
    some = lambda low, high: torch.empty(count, device=strips.device).uniform_(low, high)
    across, down = some(.9, 1.1), some(.9, 1.12)
    # Strips are filled from the left, so that edge stays about where it is.
    turn = torch.stack([torch.stack([across, some(-.35, .35), across - 1 + some(-.05, .05)], 1), torch.stack([some(-.12, .12), down, some(-.09, .09)], 1)], 1)
    moved = F.grid_sample(strips, F.affine_grid(turn, strips.shape, align_corners=False), align_corners=False)
    soft = F.avg_pool2d(moved, 3, 1, 1)
    mix = (some(-.6, 1) * (torch.rand(count, device=strips.device) < .5)).view(-1, 1, 1, 1)
    return (moved + (soft - moved) * mix).clamp(0, 1) ** some(.7, 1.4).view(-1, 1, 1, 1)


def to_card(*sources):
    """File by file, so that a large set does not have to fit in memory twice."""
    parts = [(file, extra, os.path.getsize(file) // (extra + SIZE)) for files, extra in sources for file in files]
    strips, at = torch.empty((sum(count for _, _, count in parts), 2, HEIGHT, WIDTH), dtype=torch.uint8, device='cuda'), 0
    for file, extra, count in parts:
        strips[at:at + count] = torch.from_numpy(np.fromfile(file, np.uint8).reshape(count, extra + SIZE)[:, extra:]).cuda().view(count, 2, HEIGHT, WIDTH)
        at += count
    return strips


def copies(chances):
    """How often each strip is seen this time round. 2.3 is twice, and once more for three in ten."""
    return (chances + torch.rand_like(chances)).long()


def spell(guesses):
    texts = []
    for row in guesses.argmax(2).T.cpu().numpy():
        text, before = '', 0
        for guess in row:
            if guess and guess != before: text += CHARACTERS[guess - 1]
            before = guess
        texts.append(text)
    return texts


if __name__ == '__main__':
    folder, epochs, name = sys.argv[1], int(sys.argv[2]), sys.argv[3]
    widths = [int(width) for width in sys.argv[4].split(',')] if len(sys.argv) > 4 else [14, 28, 40, 56, 56]
    torch.backends.cudnn.benchmark = True
    files, extra, labels = drawn(folder, 'train')
    real, _, read = drawn(folder, 'real')
    strips = to_card((files, extra), (real, extra), others(folder))
    first_real, labels = len(labels), labels + read
    last_real, repeats = len(labels), REAL_SHARE * first_real / max(1, len(read))
    labels += [''] * (len(strips) - len(labels))
    targets = np.zeros((len(labels), LONGEST), np.int64)
    for at, label in enumerate(labels): targets[at, :len(label)] = [CHARACTERS.index(letter) + 1 for letter in label]
    targets, lengths = torch.from_numpy(targets).cuda(), torch.tensor([len(label) for label in labels]).cuda()
    files, extra, truth = drawn(folder, 'val')
    check = to_card((files, extra)).float() / 255

    net, loss_of, began = Reader(widths).cuda(), nn.CTCLoss(zero_infinity=True), time.time()
    chances = torch.ones(len(strips)).cuda()
    chances[first_real:last_real] = repeats
    batches = int(chances.sum().item()) // BATCH
    steps = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=1e-3)
    pace = torch.optim.lr_scheduler.OneCycleLR(steps, 6e-3, total_steps=epochs * batches)
    guesses_each = torch.full((BATCH,), WIDTH // 2, dtype=torch.long).cuda()
    for epoch in range(epochs):
        order, total = torch.arange(len(strips)).cuda().repeat_interleave(copies(chances)), 0
        order = order[torch.randperm(len(order)).cuda()].repeat(2)  # twice, as chance may leave it a little short
        for batch in range(batches):
            chosen = order[batch * BATCH:(batch + 1) * BATCH]
            x = strips[chosen].float() / 255
            if epoch: x = jolt(x)
            if epoch: x = (x + torch.randn_like(x) * .02) * (.85 + .3 * torch.rand(BATCH, 2, 1, 1).cuda())
            loss = loss_of(net(x).log_softmax(2).float(), targets[chosen], guesses_each, lengths[chosen])
            steps.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 5)
            steps.step()
            pace.step()
            total += loss.detach()
        if epoch % 4 == 3 or epoch == epochs - 1:
            net.eval()
            with torch.no_grad(): read = sum([spell(net(check[at:at + 1000])) for at in range(0, len(check), 1000)], [])
            net.train()
            print(epoch + 1, f'loss {total.item() / batches:.3f}, drawn clocks read exactly {np.mean([a == b for a, b in zip(read, truth)]):.3f}, {time.time() - began:.0f} s', flush=True)
    torch.save(net.state_dict(), os.path.join(folder, f'{name}.pt'))
