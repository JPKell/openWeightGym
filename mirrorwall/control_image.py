"""ControlNet control images, prepared before they reach stable-diffusion.cpp.

The unpatched runtime refuses `image_preprocess` without a DGL script and only fits a control
image to the canvas, so OWG crops and resizes it to the output and finds edges itself. The edge
finder follows the runtime's own canny (`src/runtime/preprocessing.hpp`): grayscale, a 5×5
Gaussian (σ 1.4), Sobel gradients, non-maximum suppression and a double threshold. Hysteresis
keeps a weak edge pixel only when it connects to a strong one. Pillow does the whole-image passes
in C; Python visits only the pixels above the low threshold.
"""
from __future__ import annotations

from array import array
import math

from PIL import Image, ImageChops, ImageFilter, ImageMath, ImageOps

# Fractions of the strongest gradient: the runtime's default high threshold, and half of it as the low one.
HIGH = 0.08
LOW = 0.04
_TAN_22 = math.tan(math.radians(22.5))
_TAN_67 = math.tan(math.radians(67.5))


def _gaussian():
    """The 5 × 5 Gaussian blur (sigma 1.4) that smooths the image before its edges are found."""
    sigma = 1.4
    values = [math.exp(-(x * x + y * y) / (2 * sigma * sigma)) for y in range(-2, 3) for x in range(-2, 3)]
    return ImageFilter.Kernel((5, 5), values, scale=sum(values))


def fit(image, width, height):
    """Scale to cover width × height, centre-crop the overflow and resample with Lanczos."""
    return ImageOps.fit(image.convert('RGB'), (width, height), Image.Resampling.LANCZOS)


def edges(image, high=HIGH, low=LOW):
    """White edges on black, as canny ControlNets expect, at the image's own size."""
    width, height = image.size
    gray = image.convert('L').filter(_gaussian()).convert('F')

    def at(dx, dy):
        """The image shifted so each pixel takes the value at (x+dx, y+dy); wrapped borders are skipped below."""
        return ImageChops.offset(gray, -dx, -dy)

    g = {(dx, dy): at(dx, dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if dx or dy}
    gx = ImageMath.lambda_eval(lambda a: a['r1'] + 2 * a['r0'] + a['r2'] - a['l1'] - 2 * a['l0'] - a['l2'],
                               r0=g[(1, 0)], r1=g[(1, -1)], r2=g[(1, 1)], l0=g[(-1, 0)], l1=g[(-1, -1)], l2=g[(-1, 1)])
    gy = ImageMath.lambda_eval(lambda a: a['d1'] + 2 * a['d0'] + a['d2'] - a['u1'] - 2 * a['u0'] - a['u2'],
                               d0=g[(0, 1)], d1=g[(-1, 1)], d2=g[(1, 1)], u0=g[(0, -1)], u1=g[(-1, -1)], u2=g[(1, -1)])
    squared = ImageMath.lambda_eval(lambda a: a['x'] * a['x'] + a['y'] * a['y'], x=gx, y=gy)
    border = Image.new('F', (width, height), 0.0)
    if width > 2 and height > 2:
        border.paste(1.0, (1, 1, width - 1, height - 1))
    squared = ImageMath.lambda_eval(lambda a: a['s'] * a['b'], s=squared, b=border)
    strongest = squared.getextrema()[1]
    out = bytearray(width * height)
    if strongest <= 0:
        return Image.frombytes('L', (width, height), bytes(out)).convert('RGB')
    magnitude = array('f', squared.tobytes())
    xs, ys = array('f', gx.tobytes()), array('f', gy.tobytes())
    high_sq, low_sq = strongest * high * high, strongest * low * low
    step = {0: (1, 0), 1: (1, 1), 2: (0, 1), 3: (-1, 1)}  # neighbours along the gradient
    strong, weak = [], set()
    for index, value in enumerate(magnitude):
        if value < low_sq:
            continue
        x, y = abs(xs[index]), abs(ys[index])
        if y <= _TAN_22 * x:
            direction = 0
        elif y >= _TAN_67 * x:
            direction = 2
        else:
            direction = 1 if (xs[index] > 0) == (ys[index] > 0) else 3
        dx, dy = step[direction]
        offset = dy * width + dx
        if value < magnitude[index + offset] or value < magnitude[index - offset]:
            continue
        if value >= high_sq:
            strong.append(index)
        else:
            weak.add(index)
    neighbours = [dy * width + dx for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dx or dy]
    while strong:
        index = strong.pop()
        out[index] = 255
        for offset in neighbours:
            if index + offset in weak:
                weak.discard(index + offset)
                strong.append(index + offset)
    return Image.frombytes('L', (width, height), bytes(out)).convert('RGB')


def prepare(image, width, height, find_edges):
    """The control image the runtime receives: fitted to the output, and reduced to edges when asked."""
    fitted = fit(image, width, height)
    return edges(fitted) if find_edges else fitted
