# Ask motion reference

[Gabriel's progress motion](https://x.com/gabriell_lab/status/2133219066382827598), 16 December 2026. The downloaded H.264 video is 2048 × 1536, 30 fps, 482 frames (16.0667 seconds). Frame numbers below start at zero and time is frame ÷ 30. Every frame was extracted at the source rate. RGB measurements are from the decoded BT.709 video, so compression and the background affect the sampled colours.

## Timeline

The reference is a deployment progress animation, zoomed into a status strip and step list. The fourth row is cut off. Its dot field travels downward behind two stationary surfaces. A soft coloured glow peaks as a step completes. Neither the surfaces nor the text rows move.

| Frames inclusive | Time (s) | Visible phase |
| --- | --- | --- |
| 0–69 | 0–2.30 | Preparing. First step active, subsequent steps grey. Dots descend. |
| 70–89 | 2.33–2.97 | First icon begins turning green at 70. Status word changes at 75–88. Second step starts darkening at 75–76. |
| 90–189 | 3.00–6.30 | Building. First check stays green. Second row shimmers. |
| 190–209 | 6.33–6.97 | Second icon begins turning green at 190. Status word changes at 195–208. Third step starts darkening at 195–196. |
| 210–310 | 7.00–10.33 | Deploying. Two completed checks, third row active. |
| 311–331 | 10.37–11.03 | Third icon begins turning green at 311. Status word changes at 316–330. |
| 332–430 | 11.07–14.33 | Going live. Three completed checks, fourth row active. |
| 431–449 | 14.37–14.97 | Fourth icon turns green. Status changes at 436–444, then briefly reads “is live”. |
| 450–481 | 15.00–16.03 | Status changes back at 450–463. Rows 2–3 return to grey at 447–457. Green disappears from all visible step icons by 468. Preparing again. |

Status boundaries use an absolute RGB difference on the status-word rectangle `(1320,316)–(1800,404)` on successive frames. Icon transitions use green pixels (G−R > 30 and G−B > 10 in an area around each icon). In the first transition, the word starts changing at 75, has its largest difference at 80, and stabilizes at 89. This gives an observed duration of 14 frames (467 ms), with the strongest change near its middle. The three later changes follow the same pattern. The outgoing and incoming letters overlap and blur. The compressed pixels do not identify the exact easing or blur kernel. They can be approximated with a 467 ms opacity crossfade and a small blur at the midpoint.

## Dots

At frame 15, a horizontal scan through y=607 shows square marks 16–18 source pixels wide, typically 17 px, separated by 24–26 px. Centers at x=505.5, 547.5, 674.5, 717.5, 759.5, 801.5, 844, 886, 928.5, 970.5 and 1013 demonstrate a 42.25 px lattice. Row centers are y=523, 565, 607, 648, 690, 731. The upper and lower panels occlude the field. The grid stays fixed; each cell changes brightness and the envelope descends, disappearing behind the lower surface and wrapping behind the upper one.

Representative frame 15 centre colours on the y=607 row are teal `#98beca`, blue `#a2bce3`, darker blue `#a0bce4` and lavender `#c9d0e7`. Adjacent background samples range from `#eff3f2` to `#f3f5f5`. These are composite colours. The original fill and alpha are underdetermined; relative RGB darkness measures the observed strength. For example, the teal mark at (759.5,607) is 52.7 RGB levels darker on average than its nearby background (21% of full RGB scale). The field tapers towards its left and right edges.

The table shows the weighted centre of the visible field. Each sample sums only cell darkness more than four RGB levels below its adjacent background. The source-size Y values are twice those from the half-size measurement grid.

| Frame | t (s) | Visible sampled cells | Weighted centre Y (px) | Total darkness |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 0.00 | 62 | 576 | 1480 |
| 10 | 0.33 | 76 | 599 | 1702 |
| 20 | 0.67 | 85 | 631 | 1712 |
| 30 | 1.00 | 63 | 667 | 1200 |
| 40 | 1.33 | 52 | 680 | 788 |
| 50 | 1.67 | 33 | 694 | 386 |
| 60 | 2.00 | 21 | 710 | 267 |
| 80 | 2.67 | 17 | 650 | 253 |
| 100 | 3.33 | 36 | 554 | 668 |
| 120 | 4.00 | 63 | 584 | 1490 |
| 240 | 8.00 | 62 | 574 | 1466 |
| 360 | 12.00 | 62 | 582 | 1428 |
| 480 | 16.00 | 61 | 574 | 1450 |

The nearly repeating samples at 0, 120, 240, 360 and 480 establish an approximately 4 s period. The visible weighted centre accelerates from about 70 to 107 px/s during the first second before slowing near the occlusion. The rapid upward return is a wrap with the field near minimum brightness, rather than a reverse sweep. A fixed lattice with staggered row opacity and a soft horizontal envelope produces this behaviour without moving individual dots or looping raster frames.

## Gradient and depth

The stationary surfaces have a near-white interior (`#f7faf9` at x=1500,y=780, frame 0). The unlit rim at x=1500,y=751 is `#dbdedd`, and the rim at the pulse peak is `#c6ccd7` (frame 80). There is a broad neutral shadow even at rest. No geometry changes in the sampled frames.

The transition glow is a wide blue/teal-to-violet field with a violet peak on alternate steps. Samples are effective colours from the rendered video, not the original gradient stops.

| Point (source pixels) | Rest, frame 0 | Peak, frame 80 | Alternate peak, frame 200 |
| --- | --- | --- | --- |
| (800,710) | `#ebeded` | `#d0d6e3` | `#d1d7e4` |
| (1400,710) | `#e9eceb` | `#d6d9e6` | `#d7d7e5` |
| (1860,710) | `#ebeeed` | `#d9dce9` | `#d5d1e2` |
| (1400,660) | `#eef0f0` | `#dee3ee` | `#e0dfeb` |
| (1400,610) | `#eaedef` | `#e2e8ee` | `#e6e5ed` |
| (1400,560) | `#eceeee` | `#e7ebed` | `#e5e7eb` |
| (1400,500) | `#e6e8e8` | `#e2e5e5` | `#e1e4e4` |

Using the red-channel drop from resting to minimum at (800,710), the first pulse begins around frame 55, reaches half intensity around 66, reaches its minimum at 78–84, passes half on the way out around 100, and returns near rest by 112. Rise ≈ 0.8 s, hold ≈ 0.2 s, decay ≈ 0.9 s. At x=1400 the blue/lavender brightness difference fades across about 150 source px above the rim. The effective 50% vertical falloff is around 60 px above the rim. The rendered colours determine these falloffs, while actual CSS gradient stops, opacity, and shadow blur are not identifiable independently from the video.

Step labels retain their baseline and shape. A moving pale band periodically lightens active and waiting letters, and completed lines stay dark. A green dashed ring forms around a check over roughly 0.9 s (first icon green pixels rise from 14 at 70 to ~400 at 100). The next row becomes active immediately when its status changes. The clip shows deployment states and no text answer or result card; there is no observed answer-stream reveal timing.

## Daylens application

Keep the existing Daylens window from #76, its real thinking/reading/writing events, and the Enterprise tokens. Use the four-second descending dot envelope and soft gradient pulse as a calm background to the window and phase label. In a native-size panel, a 3–4 px mark and approximately 8 px pitch are the scaled equivalent of the magnified source. The `--work-1`, `--work-2` and `--work-3` hues (blue, teal, violet) and softened versions against the current surface provide the colour range. The window uses `--focus`, blue in Enterprise and amber in the personal app. Keep a 467 ms phase crossfade as decoration. When the first statement arrives it is visible immediately, and only its entry styling animates. If Ask finishes instantly, show its result instantly. The web firm-report Ask computes locally, so a brief entrance effect is appropriate there instead of invented progress steps.

The preview is a Daylens panel with its own typography, window mark, composer and sample answer. The reference clip's sequence is useful for comparing movement and perceived cadence. Its deployment interface and words are specific to the reference.

## Prototype verification

The standalone HTML preview was rendered at the same 2048 × 1536 resolution, 30 fps and 482 frames as the source. The side-by-side video and RGB frame-difference contact sheet use the same frame timestamps. The difference sheet compares the two layouts directly, so differences in text and geometry are expected. The dot-field sweep and glow cadence are synchronized for the first two phases; once the answer starts, the field becomes compact to make room for the arriving words.

After the first render, the individual squares were varied in intensity and the compact glow was softened at its edges. The final 360 px native-size prototype was measured in headless Chromium on macOS at device scale factor 2. In four 4.5-second runs (light and dark, normal and reduced motion), all four produced 270 frame intervals at 60.0 fps, p95 at most 16.8 ms and zero intervals greater than 25 ms. Reduced-motion runs had zero active animations. These are prototype frame intervals, not desktop app measurements.

## App verification

On a Mac with a 100 Hz external display, the 1280 × 800 Enterprise app ran against invented data and controlled reader events. These are consecutive animation frame intervals in the renderer, collected separately from screen recording. They measure rendering cadence while waiting for the next event. They do not measure provider latency.

| Phase | Theme | Intervals | Frames/s | p95 | Longest |
| --- | --- | ---: | ---: | ---: | ---: |
| Thinking | Light | 450 | 100.00 | 10.8 ms | 11.0 ms |
| Reading | Dark | 450 | 99.98 | 10.9 ms | 11.1 ms |
| Writing | Light | 450 | 100.00 | 11.0 ms | 11.1 ms |

The desktop regression test switches on reduced motion during the label change, verifies that all motion stops, checks the first sentence on the next animation frame, and withdraws the answer. Reports checks the first frame after submit on the web at desktop and phone widths. The answer is already present, with a single header pulse when motion is enabled.
