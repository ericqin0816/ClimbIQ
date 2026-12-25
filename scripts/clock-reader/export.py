"""Write the trained networks as TypeScript, one byte per number.

    python export.py first.pt second.pt
"""
import base64
import json
import os
import sys

import numpy as np
import torch

from train import Reader

TARGET = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../src/lib/wallClock/readerWeights.ts')
HEADER = '''/** Trained numbers of the clock digit reader, one byte each. Generated; see scripts/clock-reader/README.md. */
export interface ReaderLayer { inputs: number; outputs: number; kernel: number[]; pad: number[]; pool?: number[]; relu: boolean; scales: number[]; bias: number[]; data: string }

/** Two networks that were trained apart. */
export const READERS: ReaderLayer[][] = [
'''
short = lambda numbers: [float(f'{number:.5g}') for number in numbers]



def layers(file):
    state = torch.load(file, map_location='cpu')
    net = Reader([numbers.shape[0] for name, numbers in state.items() if name.endswith('.0.weight')])
    net.load_state_dict(state)
    lines = []
    for part in net.f:
        if isinstance(part, torch.nn.MaxPool2d):
            size = part.kernel_size
            lines[-1]['pool'] = list(size) if isinstance(size, tuple) else [size, size]
            continue
        conv, norm = (part[0], part[1]) if isinstance(part, torch.nn.Sequential) else (part, None)
        weights = conv.weight.detach().numpy().copy()
        if norm is None: bias = conv.bias.detach().numpy()
        else:  # folded into the layer before it
            gain = (norm.weight / torch.sqrt(norm.running_var + norm.eps)).detach().numpy()
            weights *= gain[:, None, None, None]
            bias = norm.bias.detach().numpy() - norm.running_mean.numpy() * gain
        scales = np.abs(weights).reshape(len(weights), -1).max(1) / 127
        packed = np.clip(np.round(weights / scales[:, None, None, None]), -127, 127).astype(int) + 128
        padding = conv.padding if isinstance(conv.padding, tuple) else (conv.padding, conv.padding)
        lines.append(dict(inputs=weights.shape[1], outputs=weights.shape[0], kernel=list(weights.shape[2:]), pad=list(padding), relu=norm is not None,
                          scales=short(scales), bias=short(bias), data=base64.b64encode(packed.astype(np.uint8).tobytes()).decode()))
    return lines


with open(TARGET, 'w', newline='\n') as file:
    file.write(HEADER + ''.join('  [\n' + ''.join(f'    {json.dumps(line)},\n' for line in layers(name)) + '  ],\n' for name in sys.argv[1:]) + '];\n')
