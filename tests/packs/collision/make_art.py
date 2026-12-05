#!/usr/bin/env python3
"""Generate the collision test pack's art. Re-run after changing it."""
import os

from PIL import Image

ART = os.path.join(os.path.dirname(os.path.abspath(__file__)), "art")
Image.new("RGB", (200, 40), (0x30, 0x60, 0x30)).save(os.path.join(ART, "bg.png"))
Image.new("RGB", (4, 4), (0xff, 0xff, 0xff)).save(os.path.join(ART, "dot.png"))
