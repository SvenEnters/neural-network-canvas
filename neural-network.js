/*
 * Neural network canvas, version 1.0.0
 *
 * An interactive, scientifically inspired neural network that grows from the
 * pointer, drawn on one full-window canvas. One file, plain ES5, no
 * dependencies, no build step.
 *
 * What it does
 * 1. Network. The canvas starts empty. Moving the pointer leaves a
 *    short-lived glowing trail and seeds neurons along the way; each one
 *    joins its nearest neighbour through a natural axon that ends in a
 *    synapse on a dendrite (the pointer's own path is not kept). Resting the
 *    pointer hatches a neuron on the spot, wired as it hatches, or swells the
 *    one under it. A click sends an echo through the network and makes it
 *    grow faster for a moment. Retracing the same stroke again and again
 *    forges an axon along the average of the passes. Once a first neuron
 *    exists the network also colonises the screen on its own, up to a budget
 *    that follows the screen area; resting and insisting still add neurons
 *    after that, up to MAX_NEURONS.
 *    Impulses run along the axons: in the direction the pointer moves, away
 *    from a click, and a few on their own. They wait a moment at each
 *    synapse, run faster on myelinated axons, and about one neuron in five is
 *    an inhibitory interneuron that silences the cell that recruited it.
 *    On a myelinated axon the impulse jumps from node to node (saltatory
 *    conduction): it darts under each sleeve, small and faint.
 * 2. Tissue. There are two focus depths: the sharp plane, and a blurred deep
 *    plane that holds some small neurons, a capillary mesh and astrocytes.
 *    The mesh is built once, unseen, and is revealed outward from the grown
 *    neurons, segment after segment; blood cells flow through it and
 *    astrocytes settle beside the finished capillaries. Blood runs faster for
 *    a while beside neurons that have just fired (neurovascular coupling).
 * 3. Lesion. Dragging with the middle button is a scalpel: a thin gleam
 *    follows the blade. A cell body it touches dies. A fibre it crosses is
 *    caught, carried a few pixels, then tears there with a spark: both torn
 *    halves are thrown along the blade, curl into hooks whose tips point the
 *    way it went, and keep that shape; a part held by no cell fades. A cut
 *    capillary pinches shut and leaves a dark blot. Then the torn tips grow
 *    again from their own ends: axons toward a target, dendrites back to
 *    their length, and groups still cut off are joined by new axons.
 *
 * How the file is organised (one IIFE, top to bottom)
 *    settings, canvas and layers, constants, pure helpers, state, cell
 *    builders, wiring, growth, insistence, capillaries, astrocytes, impulses,
 *    drawing, deep plane and baked layers, lesion, input, layout, main loop
 *    (update steps, then draw steps, then frame() as their table of
 *    contents), error boundary, public hook, start.
 *
 * The page provides <canvas id="network">, which its CSS stretches over the
 * whole window; this file sizes the bitmap to match. For visitors who asked
 * for reduced motion nothing is drawn. If the animation ever throws,
 * guarded() stops it and hides the canvas. The only global is the read-only
 * window.NeuralNetwork: stats() and version.
 */
(function () {
    'use strict';

    var VERSION = '1.0.0';

    /* ---------- Settings ---------- */

    /* The values most worth changing, gathered here; the rest of the file
       uses them by name. The background colour lives in the page's CSS. */

    /* Palette: blue bases, as "r,g,b" */
    var COL_DENDRITE = '165,222,250';
    var COL_INHIBITORY = '120,185,230';
    var COL_AXON = '175,228,252';
    var COL_HALO = '54,162,235';
    var COL_BOUTON = '190,240,255';
    var COL_IMPULSE = '170,235,255';
    var COL_GLEAM = '225,245,255';    /* the scalpel's near-white blue, and its sparks */
    /* A capillary: three soft strokes, wide to narrow: [width in px, colour, opacity] */
    var VESSEL_STROKES = [[11, '40,110,170', .13], [7, '54,140,205', .18], [3.8, '110,180,230', .22]];

    /* Density */
    var AREA_PER_NEURON = 10000;      /* px² of canvas per neuron the network grows by itself */
    var MIN_BUDGET = 14;              /* that budget is never below this ... */
    var MAX_BUDGET = 200;             /* ... nor above this */
    var MAX_NEURONS = 260;            /* hard ceiling, however much the pointer insists */
    var NARROW_WIDTH = 576;           /* px: a narrower canvas (a phone) gets smaller neurons, no capillaries, no astrocytes */

    /* Growth pace */
    var AXON_GROWTH = .85;            /* px per ms an axon grows toward its target */
    var DENDRITE_GROWTH_MS = 1700;    /* a neuron's dendrites grow in this long */
    var COLONISE_MS = 380;            /* the network tries to add a neuron every 380 ms ... */
    var COLONISE_SPREAD_MS = 450;     /* ... to 830 ms */
    var BOOST_COLONISE_MS = 110;      /* after a click: every 110 ms ... */
    var BOOST_COLONISE_SPREAD_MS = 140; /* ... to 250 ms */
    var BOOST_GROWTH = 1.9;           /* and axons and dendrites grow this much faster ... */
    var ECHO_BOOST_MS = 2800;         /* ... for this long */
    var SPONTANEOUS_MS = 1800;        /* a few impulses fire on their own this often */

    /* Impulse speeds, in px per ms: far slower than real ones, on purpose */
    var SPEED_ECHO = .55;             /* fired by a click's echo */
    var SPEED_ROUTED = .3;            /* following a planned route */
    var SPEED_POINTER = .2;           /* fired in the direction of the pointer */
    var SPEED_IDLE = .13;             /* spontaneous */
    var MYELIN_GAIN = 1.7;            /* a myelinated axon conducts this much faster */

    /* ---------- Canvas and layers ---------- */

    /* Visitors who asked for reduced motion get the empty background. */
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    /* The visible canvas comes from the page; three off-screen layers of the
       same size go with it:
       sharpLayer  finished axons and neurons of the sharp plane, drawn once
       deepLayer   finished out-of-focus things, already blurred
       scratch     where deep things are drawn sharp before being blurred */
    var CANVAS_ID = 'network';
    var canvasEl = document.getElementById(CANVAS_ID);
    if (!canvasEl || !canvasEl.getContext) return;
    function makeLayer() {
        return document.createElement('canvas').getContext('2d');
    }
    var ctx = canvasEl.getContext('2d');
    var sharpLayer = makeLayer();
    var deepLayer = makeLayer();
    var scratch = makeLayer();
    /* No 2D context: nothing is drawn, the page stays an empty background. */
    if (!ctx || !sharpLayer || !deepLayer || !scratch) return;
    var allLayers = [ctx, sharpLayer, deepLayer, scratch];
    /* Without ctx.filter there is no blur: no deep plane, no capillaries, no astrocytes. */
    var canBlur = 'filter' in ctx;

    /* The only source of randomness in the file: every generated shape goes
       through it, so a seeded generator can be substituted here. */
    var rand = Math.random;

    function sizeCtx(c) {
        c.canvas.width = Math.round(W * dpr);
        c.canvas.height = Math.round(H * dpr);
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.lineCap = 'round';
        c.lineJoin = 'round';
    }
    function wipe(c) {
        c.save();
        c.setTransform(1, 0, 0, 1, 0, 0);
        if (canBlur) c.filter = 'none';
        c.clearRect(0, 0, c.canvas.width, c.canvas.height);
        c.restore();
    }
    /* Copy a whole layer onto the visible canvas. */
    function blit(layer) {
        ctx.drawImage(layer.canvas, 0, 0, W, H);
    }

    /* ---------- Constants ---------- */

    /* Sizes, in CSS pixels */
    var BIG_R = 11;                   /* a body from this radius up counts as a big neuron */
    var NUCLEUS_START_R = 4;          /* a neuron hatching under a resting pointer */
    var NUCLEUS_PLANNED_R = 18;       /* the body its synapse is planned for, in case it grows large */
    var SOMA_EDGE_PX = 14;            /* no cell body closer than this to the edge of the canvas */
    var COLONY_EDGE_PX = 24;          /* nor a neuron the network adds by itself closer than this */
    var GLIA_EDGE_PX = 20;            /* nor an astrocyte closer than this */
    var BRANCH_STEP = 6;              /* between two points of a dendrite or a collateral */
    var AXON_STEP = 5;                /* between two points of an axon */
    var MYELIN_SLEEVE = 7;            /* axon points under one sleeve (35 px) */
    var MYELIN_PERIOD = 8;            /* one sleeve plus the bare node that follows it */
    var SLEEVE_FADE = 2;              /* axon points from a sleeve's end to where an impulse is fully dimmed (10 px) */
    var NODE_HALF = (MYELIN_PERIOD - MYELIN_SLEEVE) / 2;   /* half the bare node between two sleeves, in axon points */
    var NODE_REACH = 1.5;             /* axon points around a node where an impulse is still drawn larger (7.5 px) */
    var HEAT_CELL = 28;               /* side of one cell of the insistence grid */
    var REVEAL_RADIUS = 190;          /* a capillary shows once a grown neuron is this close */
    var COUPLING_RADIUS = 150;        /* a neuron this close to the middle of a capillary can speed its blood up */
    var HALO_PAD = 3.5;               /* the faint halo of a fibre is this much wider than its base (strokeTapered) */
    var MYELIN_MIN_W = 4.6;           /* the narrowest myelin sleeve (drawMyelin) */
    var BOUTON_REACH = 4;             /* a bouton's glow spreads this many times its radius (drawBouton) */

    /* Durations, in milliseconds */
    var REST_BEFORE_NUCLEUS_MS = 380; /* the pointer rests this long before a neuron hatches */
    var SOMA_FADE_MS = 300;           /* a cell body fades in */
    var TRAIL_MS = 450;               /* life of the pointer trail */
    var ECHO_MS = 800;                /* a click's front spreads */
    var SYN_MS = 170;                 /* synaptic delay, and length of the bouton's flash */
    var QUIET_MS = 700;               /* a neuron stays silent after an inhibitory impulse */
    var REVEAL_RESEED_MS = 4000;      /* a cut-off part of the mesh gets its own start after this */
    var COUPLING_MS = 200;            /* the neurons around each capillary are looked at this often, not every frame */
    var ACTIVITY_RISE_MS = 1500;      /* time constant of a capillary's activity while it rises: the delay of real tissue */
    var ACTIVITY_FALL_MS = 3000;      /* and while it falls */

    /* Impulses */
    var HOPS_DIRECTED = 4;            /* axons an impulse from the pointer or an echo may cross */
    var HOPS_SPONTANEOUS = 3;         /* the same for a spontaneous or a "charge" impulse */
    var FLASH_MIN = .03;              /* a flash below this is not drawn any more */

    /* Saltatory conduction: the look of an impulse on a myelinated axon,
       as shares of its ordinary size and opacity */
    var UNDER_SLEEVE_SIZE = .45;      /* its size under a sleeve */
    var UNDER_SLEEVE_ALPHA = .35;     /* its opacity under a sleeve */
    var NODE_SIZE = 1.3;              /* its size right at a node, where it is renewed */

    /* Silent caps that keep a frantic pointer from flooding the lists */
    var MAX_IMPULSES = 120;
    var MAX_DELAYED_IMPULSES = 80;
    var MAX_SYNAPSE_FLASHES = 40;
    var MAX_ECHOES = 4;

    /* Capillary discovery */
    var MAX_GROWING_VESSELS = 3;      /* segments allowed to grow at the same time */
    var REVEAL_FROM = .6;             /* a segment can be continued once it has grown this far */

    /* Neurovascular coupling: blood runs faster beside neurons that have just fired */
    var BLOOD_SPEED = .042;           /* resting flow, in pixels per millisecond */
    var BLOOD_GAIN = .6;              /* a fully active capillary flows this much faster */
    var FLASH_STRONG = .5;            /* a neuron whose flash is above this has just fired, on a screen at FLASH_STRONG_FPS */
    var FLASH_STRONG_FPS = 60;        /* a flash fades per frame: the level is rescaled for other frame rates (strongFlash) */
    var FLASH_RESCALE_MAX = 4;        /* no further than 240 Hz: the level must stay above FLASH_MIN, where a flash stops fading */
    var ACTIVITY_FULL_AT = 2;         /* firing neurons beside a capillary that call for its full activity */
    var ACTIVITY_ONE = .5;            /* activity fewer firing neurons than that call for; none call for 0 */

    /* Lesion: the middle button cuts, then the network regrows */
    var MIDDLE_BUTTON = 1;            /* ev.button of the middle button */
    var MIDDLE_BUTTONS_BIT = 4;       /* its bit in ev.buttons, while it is held */
    var CUT_REACH = 6;                /* px: a cell body dies when the blade passes this close to its edge */
    var GLIA_REACH = 16;              /* px: an astrocyte is hit this close to its body (its cloud spreads 24) */
    var SCAR_STEP = 8;                /* px between two points kept of the cut line */
    var CUT_REBAKE_MS = 150;          /* the baked layers are repainted at most this often during a cut */
    /* the blade */
    var GLEAM_MS = 250;               /* ms: the gleam covers the blade's path over this long: gone within 0.4 s */
    var GLEAM_CORE_W = 1;             /* px: the crisp core of the gleam */
    var GLEAM_GLOW_W = 2.8;           /* px: its faint soft glow */
    var GLINT_R = 4;                  /* px: the glint at the blade's tip while the button is held */
    var GLINT_CORE_R = 1.3;           /* px: the white core of the glint, and of a spark */
    var SPARK_MS = 200;               /* ms: life of the spark where a fibre tears or a capillary is cut */
    var SPARK_R = 3.5;                /* px: its radius */
    var BLADE_SPEED_SMOOTH = .5;      /* share of each new reading in the blade's smoothed speed */
    /* a fibre caught by the blade, before it tears */
    var SNAG_TEAR_PX = 14;            /* px: the blade carries the caught point this far, then the fibre tears ... */
    var SNAG_MS = 150;                /* ms: ... or after this long, whichever comes first */
    var SNAG_SPAN_PX = 32;            /* px of fibre on each side of the caught point that bend with it */
    var ERASE_MARGIN_PX = 1;          /* px added around the baked copy of a caught fibre to hide it */
    var SPINE_ERASE_W = 2.4;          /* px: what hides a spine, its stroke and its head */
    /* a fibre torn: both halves are thrown along the blade and keep that shape */
    var SWEEP_MS = 250;               /* ms: the torn ends are thrown in this long, easing out, then stay */
    var SWEEP_LEN_PX = 55;            /* px of each half, from its torn end, that bend ... */
    var SWEEP_SHARE = .6;             /* ... but never more than this share of the half */
    var SWEEP_MIN_PX = 18;            /* px: how far a slow blade throws the torn tips ... */
    var SWEEP_MAX_PX = 40;            /* px: ... and a fast one */
    var SWEEP_PER_SPEED = 30;         /* ms: in between, the blade's speed (px per ms) times this */
    var SWEEP_SLOPE = .75;            /* the throw is at most this share of the stretch it bends: a short half curls, never kinks */
    var TEAR_GAP_PX = 4;              /* px: each torn tip also draws back this far along its fibre, so a gap opens */
    var DETACHED_FADE_MS = 1500;      /* ms: a part held by no cell body fades out */
    var STUMP_FADE_MS = 1500;         /* ms: a torn half fades in this long once its cell is gone, or a newer one takes its place */
    var SOMA_DEATH_MS = 600;          /* ms: a cell body the blade touched fades out */
    var RETRACTION_BULB_R = 1.6;      /* px: the small bright end of a torn half still attached: its growth cone */
    /* a capillary cut */
    var VESSEL_FADE_MS = 1500;        /* ms: the two pieces of a cut capillary fade out */
    var PINCH_MS = 300;               /* ms: each cut end pinches shut in this long */
    var PINCH_PX = 9;                 /* px: length of the taper at a cut end */
    var PINCH_STEP = 1.5;             /* px between two points of that taper */
    var PINCH_RECEDE_PX = 2;          /* px: its point draws back this far from the cut */
    var BLOT_MS = 1500;               /* ms: the dark blot at the cut fades out */
    var BLOT_R0 = 3;                  /* px: its radius as it appears ... */
    var BLOT_R1 = 6;                  /* px: ... and as it fades */
    /* regrowth */
    var STUMP_WAIT_MS = 600;          /* ms: a torn tip waits at least this long after the tear, then grows again ... */
    var STUMP_WAIT_SPREAD_MS = 600;   /* ms: ... up to this much later; a torn dendrite waits as long */
    var REGROW_LEAD_PX = 24;          /* px: a torn axon first grows on this far the way its tip points, then curves to its target */
    var SPROUT_MS = 3000;             /* ms: a torn dendrite grows back to its length */
    var SPROUT_TURN_SHARE = .6;       /* it turns from the way its tip points back to its old way over this share of its length */
    var SPROUT_WOBBLE = .25;          /* rad: its way wanders by up to half this either way at each step, as growBranch does */
    var SPROUT_TIP_W = .35;           /* px: the fine end it tapers to, as growBranch's branches do */
    var REGROW_FIRST_MS = 500;        /* ms: pause after the cut before the first regrowth */
    var REGROW_MIN_MS = 300;          /* ms: then one regrowth starts every 300 ms ... */
    var REGROW_SPREAD_MS = 300;       /* ms: ... to 600 ms, so it reads as a recovery */
    var REGROW_FALLBACK_MS = 3500;    /* ms: groups no torn tip reached by then get new axons from their neighbours */
    var REGROW_CANDIDATES = 400;      /* nearest pairs looked at for a route around the cut */
    /* bounded lists: the oldest go first */
    var MAX_GHOSTS = 96;              /* fading remains */
    var MAX_SWEEPS = 64;              /* torn branches drawn live while they are thrown */
    var MAX_SPARKS = 64;
    var MAX_SNAGS = 16;               /* fibres caught at once; more tear at once */
    var MAX_STALE_COPIES = 32;        /* baked copies hidden until the next repaint */
    var MAX_VESSEL_GHOSTS = 48;       /* pieces of cut capillaries */
    var MAX_BLOTS = 32;
    var MAX_STUMPS = 32;              /* torn axon halves, waiting to grow again or staying */
    var MAX_SPROUTS = 32;             /* torn dendrites waiting to grow back */

    /* The deep plane: how much each kind of thing is blurred (CSS pixels) and
       dimmed. Far neurons have two depths, n.z 1 (a little behind) and n.z 2
       (further, softer); index 0 is the sharp plane and is never read. */
    var DEPTH_VESSEL = { blur: 1.4, alpha: 1 };
    var DEPTH_GLIA = { blur: 1.2, alpha: .8 };
    var DEPTH_NEURON = [null, { blur: 1.6, alpha: .5 }, { blur: 3, alpha: .3 }];

    /* ---------- Pure helpers ---------- */

    /* These depend on nothing but their arguments (and the constants above):
       they are the part of the file a test page could check in isolation. */

    /* v limited to 0..1 */
    function clamp01(v) {
        return Math.max(0, Math.min(1, v));
    }
    /* 0..1 eased at both ends */
    function smoothstep(v) {
        v = clamp01(v);
        return v * v * (3 - 2 * v);
    }
    /* 0..1 eased out: fast at first, settling at the end, as a spring comes to rest */
    function easeOut(v) {
        v = 1 - clamp01(v);
        return 1 - v * v * v;
    }
    /* distance in pixels between two things that have x and y */
    function dist(a, b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }
    /* length in pixels of the polyline P */
    function pathLength(P) {
        var len = 0;
        for (var i = 1; i < P.length; i++) len += dist(P[i], P[i - 1]);
        return len;
    }
    /* Path smoothing: Ramer-Douglas-Peucker (drop the points closer than eps
       to the simplified line), Chaikin ("it" rounds of corner cutting), then
       even resampling (one point every step pixels). */
    function rdp(P, eps) {
        if (P.length < 3) return P;
        var a = P[0], b = P[P.length - 1], L = dist(a, b) || 1, mi = 0, md = 0;
        for (var i = 1; i < P.length - 1; i++) {
            var d = Math.abs((b.x - a.x) * (a.y - P[i].y) - (a.x - P[i].x) * (b.y - a.y)) / L;
            if (d > md) { md = d; mi = i; }
        }
        if (md > eps) return rdp(P.slice(0, mi + 1), eps).slice(0, -1).concat(rdp(P.slice(mi), eps));
        return [a, b];
    }
    function chaikin(P, it) {
        for (var k = 0; k < it; k++) {
            var o = [P[0]];
            for (var i = 0; i < P.length - 1; i++) {
                var a = P[i], b = P[i + 1];
                o.push({ x: a.x * .75 + b.x * .25, y: a.y * .75 + b.y * .25 },
                    { x: a.x * .25 + b.x * .75, y: a.y * .25 + b.y * .75 });
            }
            o.push(P[P.length - 1]);
            P = o;
        }
        return P;
    }
    function resample(P, step) {
        var o = [P[0]], acc = 0;
        for (var i = 1; i < P.length; i++) {
            var a = P[i - 1], b = P[i], d = dist(a, b);
            while (acc + d >= step) {
                var k = (step - acc) / d;
                a = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
                o.push(a);
                d = dist(a, b);
                acc = 0;
            }
            acc += d;
        }
        o.push(P[P.length - 1]);
        return o;
    }
    /* Geometry of the lesion: what the blade (a segment from one pointer
       sample to the next) touches, where it crosses a fibre, and what
       crosses the cut line. */

    /* distance in pixels from point p to the segment ab */
    function pointSegDist(p, a, b) {
        var dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        var t = l2 ? clamp01(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2) : 0;
        return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
    }
    /* which side of the line oa point b is on: the sign is all that counts */
    function orient(o, a, b) {
        return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    }
    /* Whether the segments ab and cd cross each other (touching does not count). */
    function segmentsCross(a, b, c, d) {
        return orient(c, d, a) * orient(c, d, b) < 0 && orient(a, b, c) * orient(a, b, d) < 0;
    }
    /* The point a share k (0..1) of the way from a to b, with a width w when
       the points have one. */
    function lerpPoint(a, b, k) {
        var p = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
        if (a.w !== undefined) p.w = a.w + (b.w - a.w) * k;
        return p;
    }
    /* Where the segment ab crosses the segment cd, as a share of cd (0..1),
       or -1 when they do not cross. Parallel segments never cross
       (segmentsCross), so the divisor is not 0; it is checked all the same. */
    function crossingAt(a, b, c, d) {
        if (!segmentsCross(a, b, c, d)) return -1;
        var rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
        var den = rx * sy - ry * sx;
        if (!den) return -1;
        return clamp01(((c.x - a.x) * ry - (c.y - a.y) * rx) / den);
    }
    /* Where the blade ab first crosses the polyline P between its points i0
       and i1: {i, p}, (P[i], P[i + 1]) the segment it crosses and p the
       crossing point on it, or null. A zero-length blade crosses nothing. */
    function firstCrossing(a, b, P, i0, i1) {
        for (var i = i0; i < i1; i++) {
            var k = crossingAt(a, b, P[i], P[i + 1]);
            if (k >= 0) return { i: i, p: lerpPoint(P[i], P[i + 1], k) };
        }
        return null;
    }
    /* P without its last len pixels: its first points, then a new end on
       the path; [] when P is not longer than that. */
    function trimEnd(P, len) {
        var j = P.length - 1, left = len;
        while (j > 0 && dist(P[j - 1], P[j]) <= left) {
            left -= dist(P[j - 1], P[j]);
            j--;
        }
        if (j === 0) return [];
        /* the segment left has a length above left (>= 0): never a division by 0 */
        return P.slice(0, j).concat([lerpPoint(P[j], P[j - 1], left / dist(P[j - 1], P[j]))]);
    }
    /* P without its first len pixels: a new start, then its last points. */
    function trimStart(P, len) {
        return trimEnd(P.slice().reverse(), len).reverse();
    }
    /* the bounding box {x0, y0, x1, y1} of the polyline P */
    function boxOf(P) {
        var box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
        P.forEach(function (p) {
            box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y);
            box.x1 = Math.max(box.x1, p.x); box.y1 = Math.max(box.y1, p.y);
        });
        return box;
    }
    /* Whether the segment ab comes within pad pixels of box: a cheap test
       that spares the point-by-point one for most paths. */
    function boxNear(box, a, b, pad) {
        return Math.max(a.x, b.x) + pad >= box.x0 && Math.min(a.x, b.x) - pad <= box.x1 &&
            Math.max(a.y, b.y) + pad >= box.y0 && Math.min(a.y, b.y) - pad <= box.y1;
    }
    /* Whether the segment ab crosses the polyline P. */
    function crossesPolyline(a, b, P) {
        for (var i = 0; i < P.length - 1; i++) {
            if (segmentsCross(a, b, P[i], P[i + 1])) return true;
        }
        return false;
    }
    /* The part of vessel v that is in view once grown to g (0..1), as a pair
       of point indexes [first, last]. */
    function vesselRange(v, g) {
        var L = v.pts.length - 1, up = Math.max(1, Math.round(L * g));
        return v.rev ? [L - up, L] : [0, up];
    }
    /* The middle point of vessel v: where the neurons around it are counted. */
    function vesselMiddle(v) {
        return v.pts[(v.pts.length - 1) >> 1];
    }
    /* The activity the neurons around vessel v call for, firing being the
       neurons that have just fired: 1 when at least ACTIVITY_FULL_AT of them
       are close, ACTIVITY_ONE for fewer, 0 for none. */
    function activityTarget(v, firing) {
        var mid = vesselMiddle(v), near = 0;
        /* one more than that would change nothing: stop there */
        for (var i = 0; i < firing.length && near < ACTIVITY_FULL_AT; i++) {
            if (dist(firing[i], mid) < COUPLING_RADIUS) near++;
        }
        return near >= ACTIVITY_FULL_AT ? 1 : near ? ACTIVITY_ONE : 0;
    }
    /* Speed of impulse s in pixels per millisecond. */
    function impulseSpeed(s) {
        return (s.fast ? SPEED_ECHO : s.route ? SPEED_ROUTED : s.dir ? SPEED_POINTER : SPEED_IDLE) *
            (s.e.my ? MYELIN_GAIN : 1);
    }

    /* Saltatory conduction. On a myelinated axon the impulse is renewed only
       at the nodes, the bare gaps between the sleeves, and passes under each
       sleeve fast and almost unseen. The impulse keeps its linear position
       (s.t), so the time it takes to cross the axon does not change by a
       millisecond: the helpers below only say where, and how, it is shown.
       Positions are in axon points and everything depends on the place
       alone, so both directions of travel look the same. They are called for
       myelinated axons only (e.my is a list). */

    /* Whether the sleeve that starts at point q of axon e is in view yet:
       sleeves appear one by one as e.cg grows (the test drawMyelin makes).
       An impulse does not hide under a sleeve that is not drawn. */
    function sleeveShown(e, q) {
        return q + MYELIN_SLEEVE <= e.cg * (e.pts.length - 1);
    }
    /* p from 0 to 1, leaving slowly, crossing the middle fast and arriving
       slowly. The divisor never goes below .25 between 0 and 1. */
    function dartEase(p) {
        var a = p * p * p, b = (1 - p) * (1 - p) * (1 - p);
        return a / (a + b);
    }
    /* Where an impulse at linear position at is shown: it lingers at both
       ends of a sleeve, the nodes, and darts under it. Outside the sleeves
       the position is unchanged; the whole mapping is continuous and never
       goes backwards. */
    function saltatoryPosition(e, at) {
        for (var i = 0; i < e.my.length; i++) {
            var q = e.my[i];
            if (at > q && at < q + MYELIN_SLEEVE && sleeveShown(e, q)) {
                return q + MYELIN_SLEEVE * dartEase((at - q) / MYELIN_SLEEVE);
            }
        }
        return at;
    }
    /* How deep under myelin position at is, in points. Under a sleeve: the
       distance to its nearer end. Outside: minus the distance to the nearest
       sleeve end, hugely negative when no sleeve is in view. */
    function sleeveDepth(e, at) {
        var depth = -1e9;
        for (var i = 0; i < e.my.length; i++) {
            var q = e.my[i];
            if (sleeveShown(e, q)) depth = Math.max(depth, Math.min(at - q, q + MYELIN_SLEEVE - at));
        }
        return depth;
    }
    /* How far position at is from the nearest node of axon e, in points: 0
       inside it, hugely far when there is none. A node is the bare gap just
       before every sleeve in view but the first: the outer ends of the first
       and last sleeve border a bare stretch, not a node. Sleeves come into
       view in order, so the first one not in view ends the search. */
    function nodeDistance(e, at) {
        var best = 1e9;
        for (var i = 1; i < e.my.length && sleeveShown(e, e.my[i]); i++) {
            best = Math.min(best, Math.abs(at - (e.my[i] - NODE_HALF)) - NODE_HALF);
        }
        return Math.max(0, best);
    }
    /* The look of an impulse shown at position at: {size, alpha}, as shares
       of its ordinary size and opacity. Small and faint deep under a sleeve,
       ordinary on a bare stretch, a little larger at a node and just around
       it. Both follow the place smoothly, so the comet swells and fades
       without a jump (except on the frame a sleeve comes into view above it). */
    function saltatoryLook(e, at) {
        var depth = sleeveDepth(e, at);
        var covered = smoothstep(depth / SLEEVE_FADE);
        var atNode = 1 - smoothstep(nodeDistance(e, at) / NODE_REACH);
        return {
            size: (1 + (UNDER_SLEEVE_SIZE - 1) * covered) * (1 + (NODE_SIZE - 1) * atNode),
            alpha: 1 + (UNDER_SLEEVE_ALPHA - 1) * covered
        };
    }

    /* ---------- State ---------- */

    /* Layout (set by resize) */
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var W = 0;                        /* width of the canvas in CSS pixels */
    var H = 0;                        /* its height */
    var isNarrow = false;             /* narrower than NARROW_WIDTH: smaller neurons, no tissue */
    var neuronBudget = 22;            /* neurons the canvas area allows the network to grow by itself */

    /* The network (records are described in "Cell builders") */
    var neurons = [];
    var axons = [];
    var impulses = [];
    var delayedImpulses = [];         /* {s, to, at}: impulses waiting out a synaptic delay */
    var synapseFlashes = [];          /* {e, t0}: boutons releasing right now */
    var echoes = [];                  /* {x, y, t0, r}: fronts spreading from the clicks */
    var origin = null;                /* the newest neuron placed by the pointer: impulses run toward it */
    var nucleus = null;               /* the neuron swelling under a resting pointer */

    /* Pointer */
    var pointer = null;               /* {x, y} on the canvas, null when the pointer is away */
    var pointerVel = { x: 0, y: 0 };  /* smoothed movement per event, in pixels */
    var pointerTrail = [];            /* {x, y, t}: the glowing trail */
    var restPoint = null;             /* where the pointer came to rest */
    var restMs = 0;                   /* for how long it has rested there */
    var lastTracePoint = null;        /* last sample counted in traceLen */
    var traceLen = 0;                 /* distance travelled since the last neuron was seeded */
    var seedEvery = 95;               /* distance to travel before the next one */
    var focus = null;                 /* the last click: growth starts around it while boosted */
    var boostUntil = 0;               /* growth is boosted until this time */

    /* Timestamps that pace things */
    var lastCommit = 0;               /* last neuron seeded by the pointer */
    var lastEmit = 0;                 /* last impulse sent toward origin */
    var lastCharge = 0;               /* last impulse fired by resting next to a neuron */
    var nextGrow = 0;                 /* next attempt to colonise */

    /* Insistence */
    var heatCells = {};               /* 'cx,cy' -> heat cell (see heatAdd) */
    var lastCell = null;              /* key of the cell the pointer was last in */
    var nextHeat = 0;                 /* next look for a hot cluster */

    /* Tissue */
    var vessels = [];
    var vesselsBuilt = false;
    var nextReveal = 0;               /* next look for capillaries to reveal */
    var lastReveal = 0;               /* last time one was revealed */
    var nextCoupling = 0;             /* next look at the neurons around each capillary */
    var astrocytes = [];
    var nextGlia = 0;                 /* next astrocyte */

    /* Lesion */
    var cutting = false;              /* the middle button is held: the pointer is a blade */
    var bladeAt = null;               /* last blade position {x, y}; null before the first sample of a cut */
    var cutId = 0;                    /* the cuts so far: what tore during one is not cut again by it (see torn) */
    var bladeDir = { x: 0, y: 0 };    /* the blade's unit direction of travel, from its last move */
    var bladeSpeed = 0;               /* its smoothed speed, in pixels per millisecond (see trackBladeSpeed) */
    var bladeTime = 0;                /* time of its last move */
    var cutTrail = [];                /* {x, y, t, start}: the blade's recent path, for its gleam; start on a cut's first point */
    var scar = [];                    /* the cut lines since regrowth last went idle: lists of {x, y} */
    var ghosts = [];                  /* fading remains of what the blade destroyed (see addGhost) */
    var sweeps = [];                  /* torn branches drawn live while they are thrown (see addSweep) */
    var sparks = [];                  /* {x, y, t0}: where a fibre tore or a capillary was cut */
    var snags = [];                   /* fibres caught by the blade, not yet torn (see catchFibre) */
    var staleCopies = [];             /* baked copies of fibres to hide until the next repaint (see fibreCopy) */
    var vesselGhosts = [];            /* the pieces of cut capillaries (see addVesselPiece) */
    var blots = [];                   /* {x, y, t0}: the dark blots where capillaries were cut */
    var stumps = [];                  /* torn axon halves, waiting to grow again or staying (see addStump) */
    var sprouts = [];                 /* torn dendrites growing back (see addSprout) */
    var lesionDirty = false;          /* something baked changed: the layers need repainting */
    var lastLesionBake = 0;           /* last repaint during a cut */
    var regrowing = false;            /* the parts cut off are being reconnected */
    var nextRegrow = 0;               /* next regrowth */
    var fallbackAt = 0;               /* new axons between groups no torn tip reached, not before this */

    /* Main loop */
    var fps = 60;                     /* smoothed: for strongFlash, and for stats() */
    var prevFrameAt = 0;              /* timestamp of the previous frame, 0 after a pause */
    var running = false;
    var halted = false;               /* an error stopped the animation for good */
    var spontaneousTimer = 0;
    var resizeTimer = 0;

    /* ---------- Cell builders ---------- */

    /* The records. Their short field names are kept: the same letters are
       used by several kinds of record, so each field is described here once.

       neuron
         x, y      centre
         r         radius of the body
         sh        outline of the body: 10 points, in units of r
         td        its dendrites (branches)
         sa        0..1, how far the body has faded in
         g         0..1, how far the dendrites have grown
         h         flash, 1 when it fires, fading every frame
         adj       the axons that touch it, at either end
         arrived   an axon has reached it (or it is a root and needs none)
         done      its dendrites exist; false while a resting pointer swells it
         baked     drawn into a layer for good, no longer drawn every frame
         far, z    in the deep plane, and how deep: 0 sharp, 1, 2 (see setDepth)
         cd        the pointer and the echoes cannot fire it before this time
         q         it stays quiet (inhibited) until this time
         par       its incoming axon
         ph        phase of its pulse while it swells
         inh       an inhibitory interneuron
         added later, when needed:
         r0        its radius before a resting pointer started swelling it again
         grow      an existing neuron being swollen (not a hatching one)
         linked    a hatching neuron that was wired at once
         back      the angle its incoming axon arrives from
         fb        an interneuron that has sent its inhibitory axon back
         removed   killed by a lesion (axons, vessels and astrocytes have it too):
                   whoever still holds the record must let it go
         grp       index of its group, the last time networkGroups looked

       axon (an edge of the network, e in the code)
         a, b      the neuron it leaves and the one it reaches
         pts       its path: points {x, y, w} every AXON_STEP pixels, w the width
         len       length in pixels
         g         0..1, how far it has grown toward b
         cg        0..1, growth of its collaterals and myelin once it has arrived
         h         flash, as for a neuron
         col       collateral branches
         den       the dendrite of b that carries the synapse: {pts, sp, si},
                   si the index of the synapse along it; null on an inhibitory axon
         my        where each myelin sleeve starts (indexes in pts), or null
         bk        inhibitory axon only: the boutons of its basket
         inh       an interneuron's own axon
         baked     as for a neuron
         quick     it grows faster (the axon of a hatching neuron)
         box       bounding box of pts, its side branches and den, made by
                   edgeBox when a blade first comes by (branches, den and
                   vessels have a box of their own pts, made by pathBox)
         g0        grown again from a stump: the share of pts that was the
                   stump, where its growth started again (growFromStump)
         denKept   it grew back to the dendrite of its old synapse
         snag      caught by the blade right now (see catchFibre); branches
                   and den have it too, and also while they are thrown after
                   they tore (a sweep, see addSweep): drawn live meanwhile

       branch (a dendrite, or a collateral of an axon)
         pts       points {x, y, w}
         s, e      the part of its owner's growth (0..1) during which it extends
         sp        spines: {i, a, l}, point index, angle, length
         tip       {r}, the terminal bouton drawn on a collateral, or null
         u         collateral only: where it leaves its axon, 0..1
         torn      the cut (cutId) during which it last tore: its torn end is
                   thrown ahead along the blade's way, so that cut passes
                   over it (den and stumps have it too)

       impulse: {e, from, t} is common, e the axon it runs on, from the neuron
       it left, t its position 0..1. Then one of two forms:
         hop       {hops, dir, fast}: at each neuron it picks the next axon, in
                   direction dir when there is one, for hops axons at most
         route     {route, fast}: it follows the listed axons. An empty
                   route still makes it a routed impulse (speed, no synaptic
                   delay)

       Vessels, astrocytes and heat cells are described where they are made:
       vesselSegment, makeAstrocyte, heatAdd. */

    function makeSpine(index, angle) {
        return { i: index, a: angle + (rand() < .5 ? -1 : 1) * (1.2 + rand() * .7), l: 1.6 + rand() * 2.2 };
    }

    /* A wandering, tapering branch that may fork (forks: how many levels of
       forks are still allowed). Forks are pushed into out before their
       parent: that order is the drawing order. */
    function growBranch(px, py, angle, len, w, forks, s, e, out) {
        var n = Math.max(5, Math.round(len / BRANCH_STEP)), pts = [{ x: px, y: py, w: w }];
        var an = angle, curl = (rand() - .5) * .1, spines = [];
        for (var i = 1; i <= n; i++) {
            an += (rand() - .5) * .55 + curl;
            px += Math.cos(an) * BRANCH_STEP;
            py += Math.sin(an) * BRANCH_STEP;
            var ww = w * Math.pow(1 - i / n, 1.3) + .35;
            pts.push({ x: px, y: py, w: ww });
            /* dendritic spines: tiny bumps all along (drawn on dendrites only) */
            if (i > 2 && i < n - 1 && rand() < .35) spines.push(makeSpine(pts.length - 1, an));
            if (forks > 0 && i > 1 && i < n - 1 && rand() < .12) {
                var bs = s + (e - s) * i / n;
                growBranch(px, py, an + (rand() < .5 ? -1 : 1) * (.45 + rand() * .7), len * (.4 + rand() * .3),
                    ww * .75, forks - 1, bs, Math.min(.92, bs + .3), out);
            }
        }
        if (pts.length > 2) {
            out.push({ pts: pts, s: s, e: e, sp: spines, tip: rand() < .45 ? { r: .9 + rand() * 1.3 } : null });
        }
    }

    /* inh: an inhibitory interneuron, rounder and smoother than the others */
    function makeNeuron(px, py, r, inh) {
        var tilt = rand() * 3.14, stretch = inh ? 1 + rand() * .08 : 1.15 + rand() * .3, shape = [];
        for (var i = 0; i < 10; i++) {
            var a = i / 10 * 6.283, rr = inh ? .93 + rand() * .14 : .84 + rand() * .32;
            var cx = Math.cos(a) * rr * stretch, cy = Math.sin(a) * rr;
            shape.push({ x: cx * Math.cos(tilt) - cy * Math.sin(tilt), y: cx * Math.sin(tilt) + cy * Math.cos(tilt) });
        }
        return {
            x: px, y: py, r: r, sh: shape, td: [], sa: 0, g: 0, h: 0, adj: [],
            arrived: false, done: false, baked: false, far: false, cd: 0, q: 0, par: null,
            ph: rand() * 7, inh: !!inh
        };
    }

    /* Freeze a neuron: grow its dendrites, leaving room for the incoming axon
       (back: the angle it arrives from, null when there is none). */
    function growDendrites(n, back) {
        var r = n.r, td = [];
        var count = n.inh ? 5 + Math.floor(rand() * 2) : 3 + Math.floor(rand() * 3) + (r > BIG_R ? 2 : 0);
        var a0 = rand() * 6.283, kept = 0;
        for (var i = 0; i < count; i++) {
            var a = a0 + i / count * 6.283 + (rand() - .5) * .6;
            if (back != null) {
                var df = Math.abs(a - back) % 6.283;
                if (df > 3.1416) df = 6.283 - df;
                if (df < .55) continue;
            }
            var s = .08 + kept / count * .4 + rand() * .05;
            kept++;
            growBranch(n.x + Math.cos(a) * r * .6, n.y + Math.sin(a) * r * .6, a,
                ((n.far ? 28 : 36) + r * 6.5 + rand() * 36) * (n.inh ? .65 : 1), r * .38, n.inh ? 1 : 2,
                s, Math.min(.92, s + .42), td);
        }
        /* interneurons have smooth dendrites: no spines */
        if (n.inh) td.forEach(function (t) { t.sp = []; });
        n.td = td;
        n.done = true;
    }

    /* Whether a neuron lives in the deep plane, and how deep. The caller rolls
       the dice for isFar; the depth is rolled here. */
    function setDepth(n, isFar) {
        n.far = isFar;
        n.z = isFar ? (rand() < .4 ? 2 : 1) : 0;
    }

    /* The path of an axon from a to b, through the points of trace (empty: a
       natural curve), smoothed, with a width at every point. */
    function axonPath(a, b, trace) {
        /* Stop at the first point that reaches the target, so the start of the
           next gesture never bends the end of this axon into a loop. */
        var cut = trace.length;
        for (var c = 0; c < trace.length; c++) {
            if (dist(trace[c], b) < b.r + 14 || (b.nb && dist(trace[c], b.nb) < b.nb.r + 22)) { cut = c; break; }
        }
        var P = [{ x: a.x, y: a.y }]
            .concat(trace.slice(0, cut).filter(function (p) { return dist(p, a) > a.r; }))
            .concat([{ x: b.x, y: b.y }]);
        /* a winding trace is simplified harder than a direct one */
        var detour = pathLength(P) / (dist(a, b) || 1);
        P = rdp(P, detour > 2.2 ? 26 : 10);
        if (P.length === 2) {
            var dd = dist(a, b) || 1, bend = (rand() - .5) * .35 * dd;
            var mid = { x: (a.x + b.x) / 2 - (b.y - a.y) / dd * bend, y: (a.y + b.y) / 2 + (b.x - a.x) / dd * bend };
            P = [P[0], mid, P[1]];
        }
        P = resample(chaikin(P, 3), AXON_STEP);
        var n = P.length, w0 = Math.max(1.6, a.r * .42), tot = Math.max(1, (n - 1) * AXON_STEP);
        /* Organic meander: two waves along the axon, pinned at both ends, so even a
           straight gesture never leaves a straight line. */
        var amp = Math.min(1, tot / 140), ph1 = rand() * 7, ph2 = rand() * 7;
        var a1 = (4 + rand() * 5) * amp, l1 = 28 + rand() * 22, a2 = (1.2 + rand() * 1.3) * amp, l2 = 9 + rand() * 6;
        return P.map(function (p, i) {
            var s = i * AXON_STEP, w = w0 * Math.pow(1 - s / tot, 1.05) + .7;
            if (s > 12 && s < tot * .6 && i % 4 === 0) w *= .5;
            var pv = P[Math.max(0, i - 1)], nx = P[Math.min(n - 1, i + 1)];
            var dx = nx.x - pv.x, dy = nx.y - pv.y, dl = Math.hypot(dx, dy) || 1;
            var env = Math.pow(Math.sin(i / Math.max(1, n - 1) * 3.14), .7);
            var o = env * (a1 * Math.sin(s / l1 + ph1) + a2 * Math.sin(s / l2 + ph2));
            return { x: p.x - dy / dl * o, y: p.y + dx / dl * o, w: w };
        });
    }

    /* A dendrite of b, from its soma through the synapse point sy and a little
       beyond, gently curved and tapering, with spines. */
    function synDendrite(b, sy) {
        var d = dist(b, sy) || 1, ux = (sy.x - b.x) / d, uy = (sy.y - b.y) / d;
        var tot = d + 10 + rand() * 16, st = b.r * .6, n = Math.max(4, Math.round((tot - st) / AXON_STEP));
        var bend = (rand() - .5) * 8, w0 = Math.max(1, b.r * .38), pts = [], spines = [];
        for (var i = 0; i <= n; i++) {
            var s = st + (tot - st) * i / n, o = bend * Math.sin(Math.PI * Math.min(1, s / d)) * (s < d ? 1 : 0);
            pts.push({ x: b.x + ux * s - uy * o, y: b.y + uy * s + ux * o, w: w0 * Math.pow(1 - i / n, 1.2) + .35 });
            if (i > 1 && i < n - 1 && rand() < .35) spines.push(makeSpine(i, Math.atan2(uy, ux)));
        }
        if (b.inh) spines = [];
        /* si: where the synapse sits along this dendrite */
        return { pts: pts, sp: spines, si: Math.max(1, Math.min(n, Math.round((d - st) / (tot - st) * n))) };
    }

    /* ---------- Wiring ---------- */

    function makeEdge(a, b, pts, len, den) {
        return { a: a, b: b, pts: pts, len: len, g: 0, h: 0, cg: 0, col: [], baked: false, den: den };
    }
    function registerEdge(e) {
        axons.push(e);
        e.a.adj.push(e);
        e.b.adj.push(e);
    }
    function otherEnd(e, n) {
        return e.a === n ? e.b : e.a;
    }

    /* An inhibitory interneuron's own short axon. It goes back to the cell that
       recruited it and ends in a few boutons around that cell's body (a
       basket), where inhibition weighs most. No dendrite is involved. */
    function inhLink(a, b) {
        var d = dist(a, b) || 1;
        var angle = Math.atan2(a.y - b.y, a.x - b.x) + (rand() < .5 ? -1 : 1) * (.5 + rand() * .5);
        var ring = b.r * 1.12 + 2.5;
        function onRing(t) {
            return { x: b.x + Math.cos(t) * ring, y: b.y + Math.sin(t) * ring };
        }
        var sy = onRing(angle);
        sy.r = 1;
        var pts = axonPath(a, sy, []);
        var e = makeEdge(a, b, pts, pathLength(pts) || d, null);
        e.inh = true;
        e.bk = [onRing(angle - .6), onRing(angle), onRing(angle + .6)];
        registerEdge(e);
    }

    /* Where the axon from a ends: not in b's soma but at a synapse on one of
       b's dendrites, a little away from the cell body, on the side the axon
       arrives from.
       plannedRadius: radius to plan for when b is still going to grow (a neuron
       being swollen by a resting pointer), so its body never swallows the
       synapse. */
    function synapsePoint(a, b, trace, plannedRadius) {
        var br = plannedRadius || b.r;
        var ap = a;
        for (var c = trace.length - 1; c >= 0; c--) {
            if (dist(trace[c], b) > br + 40) { ap = trace[c]; break; }
        }
        var dA = dist(ap, b) || 1, ux = (ap.x - b.x) / dA, uy = (ap.y - b.y) / dA;
        var sd = Math.min(dA * .45, br * 1.6 + 12 + rand() * 18);
        return { x: b.x + ux * sd, y: b.y + uy * sd, r: 1, nb: b };
    }
    /* Collateral branches: they sprout along the axon, from its start to its
       end, once the axon has reached its target. */
    function growCollaterals(e) {
        var pts = e.pts, np = pts.length;
        for (var k = 6 + Math.floor(rand() * 4); k < np - 6; k += 6 + Math.floor(rand() * 6)) {
            if (rand() > .4) continue;
            var tx = pts[k + 1].x - pts[k - 1].x, ty = pts[k + 1].y - pts[k - 1].y;
            var angle = Math.atan2(ty, tx) + (rand() < .5 ? -1 : 1) * (.5 + rand() * .8);
            var s0 = .05 + .6 * k / (np - 1);
            var first = e.col.length;
            growBranch(pts[k].x, pts[k].y, angle, 16 + rand() * 34, Math.max(.7, pts[k].w * .6), rand() < .4 ? 1 : 0,
                s0, Math.min(.95, s0 + .35), e.col);
            /* the branch and its own forks remember where they leave the axon */
            for (; first < e.col.length; first++) e.col[first].u = k / (np - 1);
        }
    }
    /* Myelin, patchy as in grey matter: a good half of the axons long enough
       carry sleeves (internodes, 35 px) separated by short bare gaps (nodes
       of Ranvier). The first stretch after the cell body and the last one
       before the synapse stay bare. e.my lists where each sleeve starts. */
    function addMyelin(e) {
        if (e.len < 100 || e.a.r < 5 || rand() >= .6) return;
        var np = e.pts.length, sleeves = [];
        var q = Math.ceil(Math.max(e.a.r + 14, e.a.r * 2.5) / AXON_STEP);
        for (; q + MYELIN_SLEEVE <= np - 6; q += MYELIN_PERIOD) sleeves.push(q);
        e.my = sleeves.length ? sleeves : null;
    }
    /* The angle, seen from b, at which the axon arrives: b grows no dendrite there. */
    function arrivalAngle(pts, b) {
        var bp = pts[Math.max(0, pts.length - 4)];
        return Math.atan2(bp.y - b.y, bp.x - b.x);
    }
    /* Axon from a to b, following the given trace (empty: a natural curve).
       Returns the angle it arrives from. It becomes b's incoming axon (b.par);
       forge() restores the previous one when b already had one.
       The order of the steps is the order of the random draws: keep it. */
    function link(a, b, trace, plannedRadius) {
        var sy = synapsePoint(a, b, trace, plannedRadius);
        var pts = axonPath(a, sy, trace);
        var e = makeEdge(a, b, pts, pathLength(pts) || 1, synDendrite(b, sy));
        growCollaterals(e);
        addMyelin(e);
        registerEdge(e);
        b.par = e;
        return arrivalAngle(pts, b);
    }

    /* A neuron seeded by the pointer joins the network through a natural axon
       from its nearest neighbour; the pointer's own path is never kept. */
    function connect(b, plannedRadius) {
        var a = nearestNeuron(b, Infinity, function (n) { return n !== b && n.done && !n.inh; });
        return link(a, b, [], plannedRadius);
    }
    /* A neuron with no incoming axon: the first of the network. */
    function rootNeuron(n) {
        growDendrites(n, null);
        n.arrived = true;
        origin = n;
    }
    /* A neuron wired to its nearest neighbour, its dendrites leaving room for
       that axon. After a lesion the survivors may all be interneurons, which
       send no ordinary axon: n then starts afresh as a root. */
    function wireNeuron(n) {
        if (hasOtherDone(n)) growDendrites(n, connect(n));
        else rootNeuron(n);
    }
    /* Another finished neuron that connect() can grow an axon from: an
       interneuron never can. */
    function hasOtherDone(n) {
        return neurons.some(function (o) { return o !== n && o.done && !o.inh; });
    }

    /* ---------- Growth ---------- */

    function doneCount() {
        return neurons.filter(function (n) { return n.done; }).length;
    }
    /* Whether p lies at least margin pixels inside the canvas. */
    function insideCanvas(p, margin) {
        return p.x > margin && p.y > margin && p.x < W - margin && p.y < H - margin;
    }
    /* Room for a cell body at p: away from the edges and from every neuron
       (minD). */
    function isFreeSpot(p, minD) {
        return insideCanvas(p, SOMA_EDGE_PX) && !neurons.some(function (n) { return dist(n, p) < minD; });
    }
    /* The nearest neuron closer than within that accept(n) lets through, or
       null. Of two equally near, the older one wins. */
    function nearestNeuron(p, within, accept) {
        var best = null, bd = within;
        neurons.forEach(function (n) {
            var d = dist(n, p);
            if (d < bd && (!accept || accept(n))) { bd = d; best = n; }
        });
        return best;
    }
    function nearestDistance(p) {
        var d = Infinity;
        neurons.forEach(function (n) { d = Math.min(d, dist(n, p)); });
        return d;
    }
    function resetTrace() {
        lastTracePoint = null;
        traceLen = 0;
    }
    function nextSeedDistance() {
        return 80 + rand() * 30;
    }

    /* Colonisation: once a first neuron exists, the network keeps growing on
       its own, from existing neurons toward the emptiest reachable part of the
       canvas. */

    /* The neurons a newcomer may grow from. */
    function colonySources() {
        var sources = neurons.filter(function (n) { return n.done && n.arrived && n.g > .25 && !n.inh; });
        /* during an echo, grow from around the click first */
        if (sources.length && focus && performance.now() < boostUntil) {
            var nearClick = sources.filter(function (n) { return dist(n, focus) < 340; });
            if (nearClick.length) sources = nearClick;
        }
        return sources;
    }
    /* Size and kind of the newcomer. The statements, and the short-circuit of
       the inhibitory test, fix the order of the random draws. */
    function rollNewcomer() {
        /* size first: about one in three is a big neuron, which needs more room */
        var q = rand(), big = q >= .66;
        var r = q < .4 ? 3.5 + rand() * 3 : !big ? 7 + rand() * 4 : 12 + rand() * 7;
        if (isNarrow) r = Math.min(r, 13);
        /* three in ten of the small and medium candidates, about one neuron in
           five overall as in real cortex, is an inhibitory interneuron:
           medium, always in focus, close to the cell that recruits it */
        var inh = !big && doneCount() >= 5 && rand() < .3;
        if (inh) r = 6 + rand() * 3;
        return { r: r, big: big, inh: inh };
    }
    /* 40 random spots around random sources: the one with the most room wins,
       with a preference for sources that have few axons. Returns {a, p}, the
       source and the spot, or null. */
    function findRoomiestSpot(sources, newcomer) {
        var big = newcomer.big, inh = newcomer.inh;
        var clearance = big ? (isNarrow ? 80 : 105) : (isNarrow ? 50 : 60);
        var minDist = inh ? 60 : isNarrow ? 70 : (big ? 120 : 95);
        var maxDist = inh ? 95 : isNarrow ? 135 : (big ? 230 : 190);
        var best = null, bestScore = 0;
        for (var tries = 0; tries < 40; tries++) {
            var a = sources[Math.floor(rand() * sources.length)], angle = rand() * 6.283;
            var d = minDist + rand() * (maxDist - minDist);
            var p = { x: a.x + Math.cos(angle) * d, y: a.y + Math.sin(angle) * d };
            if (!insideCanvas(p, COLONY_EDGE_PX) || !isFreeSpot(p, clearance)) continue;
            /* an interneuron wraps its boutons around the cell that recruits it:
               both must be in the same focal plane */
            if (inh && a.far) continue;
            var score = nearestDistance(p) - a.adj.length * 12 + rand() * 20;
            if (score > bestScore) { bestScore = score; best = { a: a, p: p }; }
        }
        return best;
    }
    /* Adds one neuron to the network. false: nothing could be added. */
    function colonize() {
        var sources = colonySources();
        if (!sources.length) return false;
        var newcomer = rollNewcomer();
        var best = findRoomiestSpot(sources, newcomer);
        if (!best) return false;
        var r = newcomer.r, inh = newcomer.inh;
        var n = makeNeuron(best.p.x, best.p.y, r, inh);
        setDepth(n, !inh && canBlur && r < 10 && rand() < (r < 6.5 ? .3 : .15));
        neurons.push(n);
        growDendrites(n, link(best.a, n, []));
        return true;
    }

    /* Resting the pointer always grows a neuron there, even on a full
       canvas: on an existing neuron that neuron grows, anywhere else a new
       one appears, up to MAX_NEURONS (false: nothing started). */
    function nucleusMaxR() {
        return isNarrow ? 15 : 26;
    }
    function startNucleus() {
        var near = nearestNeuron(restPoint, 26, function (n) { return n.done && n.arrived; });
        if (near) {
            near.r0 = near.r;
            near.grow = true;
            near.done = false;
            /* it swells in the sharp plane, drawn live */
            near.far = false;
            if (near.baked) { near.baked = false; rebake(); }
            nucleus = near;
            return true;
        }
        if (neurons.length >= MAX_NEURONS) return false;
        nucleus = makeNeuron(restPoint.x, restPoint.y, NUCLEUS_START_R);
        neurons.push(nucleus);
        /* It is wired as it hatches, by a fast axon from its nearest neighbour,
           so it never swells on its own. */
        if (hasOtherDone(nucleus)) {
            nucleus.back = connect(nucleus, NUCLEUS_PLANNED_R);
            nucleus.linked = true;
            nucleus.par.quick = true;
        }
        return true;
    }
    /* The pointer moved on: the swollen neuron is frozen at the size it reached. */
    function commitNucleus() {
        var n = nucleus;
        nucleus = null;
        if (n.grow) {
            /* an existing neuron that grew: new, longer dendrites grow again */
            n.grow = false;
            growDendrites(n, null);
            n.g = .2;
        } else if (n.linked) {
            growDendrites(n, n.back);
        } else if (origin) {
            wireNeuron(n);
        } else {
            rootNeuron(n);
        }
        origin = n;
        resetTrace();
        lastCommit = performance.now();
    }
    /* The pointer has travelled far enough: a neuron is seeded under it. */
    function commitOnPath(now) {
        lastCommit = now;
        var p = { x: pointer.x, y: pointer.y };
        if (doneCount() >= neuronBudget || !isFreeSpot(p, 52)) {
            resetTrace();
            seedEvery = nextSeedDistance();
            return;
        }
        var n = makeNeuron(p.x, p.y, rand() < .3 ? 8 + rand() * 7 : 3.5 + rand() * 3);
        setDepth(n, canBlur && n.r < 6.5 && rand() < .3);
        neurons.push(n);
        wireNeuron(n);
        origin = n;
        resetTrace();
        seedEvery = nextSeedDistance();
    }

    /* Click: an echo. Rings spread from the click, every neuron they reach
       fires outward (see spreadEchoes), and for a few seconds the network
       grows much faster, starting from the neurons closest to the click. */
    function echo(p, now) {
        echoes.push({ x: p.x, y: p.y, t0: now, r: 0 });
        if (echoes.length > MAX_ECHOES) echoes.shift();
        boostUntil = now + ECHO_BOOST_MS;
        focus = p;
        if (doneCount() >= neuronBudget) return;
        if (!origin) {
            if (!isFreeSpot(p, 50)) return;
            var first = makeNeuron(p.x, p.y, 6 + rand() * 3);
            neurons.push(first);
            rootNeuron(first);
            lastCommit = now;
        } else if (isFreeSpot(p, 60)) {
            var n = makeNeuron(p.x, p.y, 5 + rand() * 4);
            neurons.push(n);
            wireNeuron(n);
        }
        for (var k = 0; k < 3; k++) colonize();
        nextGrow = now + 150;
    }

    /* ---------- Insistence ---------- */

    /* Every pass of the pointer is recorded on a coarse grid (one more pass
       each time it comes back into a cell; it fades over a few seconds).
       Retracing roughly the same stroke always ends up creating a connection
       along the average of those passes, even when the canvas is full; the
       denser the area, the more passes it takes.
       A heat cell: {k: its key, cx, cy: grid position, v: passes, sx, sy, n:
       sums and count of the samples (their average is where the stroke went),
       t: time of the last pass, need: passes required here}. */
    function heatAdd(p, now) {
        var cx = Math.floor(p.x / HEAT_CELL), cy = Math.floor(p.y / HEAT_CELL), k = cx + ',' + cy, c = heatCells[k];
        if (!c) c = heatCells[k] = { k: k, cx: cx, cy: cy, v: 0, sx: 0, sy: 0, n: 0, t: 0, need: 3 };
        c.sx += p.x; c.sy += p.y; c.n++;
        if (k !== lastCell) {
            if (now - c.t > 140) c.v += 1;
            c.t = now;
            lastCell = k;
        }
    }
    function heatDecay(dt, now) {
        var f = Math.exp(-dt / 12000);
        for (var k in heatCells) {
            var c = heatCells[k];
            c.v *= f; c.sx *= f; c.sy *= f; c.n *= f;
            if (c.v < .08 && now - c.t > 3000) delete heatCells[k];
        }
    }
    function cellAt(cx, cy) {
        return heatCells[cx + ',' + cy];
    }
    /* Looks for a cluster of cells hot enough, and forges a connection along it. */
    function checkHeat() {
        var k, c;
        for (k in heatCells) {
            c = heatCells[k];
            var x0 = (c.cx + .5) * HEAT_CELL, y0 = (c.cy + .5) * HEAT_CELL, crowd = 0;
            neurons.forEach(function (n) { if (Math.abs(n.x - x0) < 90 && Math.abs(n.y - y0) < 90) crowd++; });
            c.need = 3 + Math.min(6, crowd * .55);
        }
        var seen = {};
        for (k in heatCells) {
            c = heatCells[k];
            if (seen[k] || c.v < c.need) continue;
            /* a cluster: hot cells, extended to neighbours at least half as hot */
            var cluster = [], stack = [c];
            seen[k] = 1;
            while (stack.length) {
                var q = stack.pop();
                cluster.push(q);
                for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) {
                    var o = cellAt(q.cx + dx, q.cy + dy);
                    if (o && !seen[o.k] && o.v >= o.need * .5) { seen[o.k] = 1; stack.push(o); }
                }
            }
            /* start over after each forced connection: the next one needs a
               fresh series of passes, and more of them where it is now denser */
            if (forge(cluster)) { heatCells = {}; lastCell = null; return; }
        }
    }
    /* The finished neuron nearest to p, within reach of a stroke's end; never
       from itself nor a neuron it is already wired to. */
    function endNeuron(p, from) {
        return nearestNeuron(p, 55, function (n) {
            if (!n.done) return false;
            return !(from && (n === from || from.adj.some(function (e) { return otherEnd(e, from) === n; })));
        });
    }
    /* The averaged points of a cluster, their weighted centre, and how far
       apart they spread. */
    function strokeStats(cluster) {
        var points = cluster.map(function (o) { return { x: o.sx / o.n, y: o.sy / o.n, v: o.v }; });
        var cx = 0, cy = 0, weightSum = 0;
        points.forEach(function (p) { cx += p.x * p.v; cy += p.y * p.v; weightSum += p.v; });
        cx /= weightSum; cy /= weightSum;
        var extent = 0;
        points.forEach(function (p) { points.forEach(function (q) { extent = Math.max(extent, dist(p, q)); }); });
        return { points: points, cx: cx, cy: cy, extent: extent };
    }
    /* Scribbling on one spot: a neuron there, wired to the network. */
    function forgeSpot(cx, cy) {
        var spot = { x: cx, y: cy }, here = endNeuron(spot);
        if (here && dist(here, spot) < 22) { here.h = 1; return true; }
        var n = makeNeuron(cx, cy, 5 + rand() * 4);
        neurons.push(n);
        if (hasOtherDone(n)) wireNeuron(n);
        else rootNeuron(n);
        return true;
    }
    /* A stroke: the averaged points ordered from one end to the other (start
       at the one farthest from the centre, then always the nearest one left),
       then smoothed. */
    function orderAlongStroke(points, cx, cy) {
        var centre = { x: cx, y: cy };
        var farthest = points.reduce(function (b, p) { return dist(p, centre) > dist(b, centre) ? p : b; }, points[0]);
        var path = [farthest], left = points.filter(function (p) { return p !== farthest; });
        while (left.length) {
            var last = path[path.length - 1], bi = 0;
            for (var i = 1; i < left.length; i++) if (dist(left[i], last) < dist(left[bi], last)) bi = i;
            path.push(left.splice(bi, 1)[0]);
        }
        return path.map(function (p, i) {
            var a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
            return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
        });
    }
    /* The neurons a forced axon runs between: {a, b}, a the one it leaves and b
       the one it reaches (null: a new neuron will be made at the far end). The
       path is reversed in place when the roles are swapped. Returns null when
       nothing can be wired (interneurons at both ends): they just flash. */
    function chooseStrokeEnds(path) {
        var e0 = path[0], e1 = path[path.length - 1];
        /* the far end never lands on a neuron already wired to the near end:
           it takes another one, or a new neuron is made there */
        var a = endNeuron(e0), b = a ? endNeuron(e1, a) : endNeuron(e1);
        if (!a) {
            if (!b) {
                a = makeNeuron(e0.x, e0.y, 4 + rand() * 3);
                neurons.push(a);
                if (hasOtherDone(a)) wireNeuron(a);
                else rootNeuron(a);
            } else {
                a = b;
                b = null;
                path.reverse();
            }
        }
        /* an interneuron only has its own inhibitory axon: it can receive a
           forced connection, never start one */
        if (a.inh) {
            if (b && !b.inh) {
                var swap = a;
                a = b;
                b = swap;
                path.reverse();
            } else {
                a.h = 1;
                if (b) b.h = 1;
                return null;
            }
        }
        return { a: a, b: b };
    }
    function wireStroke(a, b, path) {
        var trace = path.slice(1, -1);
        if (b) {
            /* b keeps the incoming axon it already had */
            var keep = b.par;
            link(a, b, trace);
            b.par = keep || b.par;
        } else {
            var end = path[path.length - 1];
            b = makeNeuron(end.x, end.y, 4 + rand() * 3.5);
            neurons.push(b);
            growDendrites(b, link(a, b, trace));
        }
        a.h = 1;
    }
    /* Turns a hot cluster into a connection. false: the canvas cannot take any
       more neurons, and nothing was done. */
    function forge(cluster) {
        var stats = strokeStats(cluster);
        if (neurons.length >= MAX_NEURONS) return false;
        if (stats.extent < 70) return forgeSpot(stats.cx, stats.cy);
        var path = orderAlongStroke(stats.points, stats.cx, stats.cy);
        var ends = chooseStrokeEnds(path);
        if (ends) wireStroke(ends.a, ends.b, path);
        return true;
    }

    /* ---------- Capillaries ---------- */

    /* A closed mesh in the deep plane, as in real cortex. Every segment runs
       from one Y junction to the next or leaves the frame, there are no blind
       ends, and blood flows through the whole mesh in one general direction.
       Their number follows the neuron budget: about one segment for five
       neurons. The mesh is built once, from the canvas size at that moment, and
       is then revealed little by little (revealVessels). Dark gaps flow along
       the segments, the red blood cells seen as shadows in the bright plasma
       (drawBloodCells). */

    /* A brick-wall graph on a jittered grid: every node has three vessels.
       A node: {x, y, adj: its segments, out: outside the frame, p: its
       position along the blood flow}. */
    function vesselGrid() {
        var spacing = Math.sqrt(1.5 * W * H / Math.max(3, .2 * neuronBudget));
        var cols = Math.ceil(W / spacing) + 4, rows = Math.ceil(H / spacing) + 4;
        var ox = (W - (cols - 1) * spacing) / 2, oy = (H - (rows - 1) * spacing) / 2;
        var flow = rand() * 6.283, fx = Math.cos(flow), fy = Math.sin(flow), nodes = [], grid = [], i, j;
        /* the whole grid is tilted at random, so vessels have no preferred direction */
        var tilt = (rand() - .5) * 1.5, ct = Math.cos(tilt), st = Math.sin(tilt);
        for (j = 0; j < rows; j++) {
            grid.push([]);
            for (i = 0; i < cols; i++) {
                /* every other row is shifted by half a cell: the brick pattern */
                var shift = j % 2 ? spacing * .25 : -spacing * .25;
                var gx = ox + i * spacing + (rand() - .5) * spacing * .6 + shift - W / 2;
                var gy = oy + j * spacing + (rand() - .5) * spacing * .6 - H / 2;
                var n = { x: W / 2 + gx * ct - gy * st, y: H / 2 + gx * st + gy * ct, adj: [] };
                n.out = n.x < 0 || n.x > W || n.y < 0 || n.y > H;
                n.p = n.x * fx + n.y * fy;   /* blood runs from low p to high p */
                grid[j].push(n);
                nodes.push(n);
            }
        }
        return { grid: grid, nodes: nodes, cols: cols, rows: rows };
    }
    /* One capillary from node lo to node hi (blood runs that way). A
       segment: {a, b: its nodes, pts, g: 0..1 how
       much of it is in view, on: it has been revealed, rev: it grows from b
       toward a, t0: when it was revealed, dur: how long it takes to grow,
       baked, gone: pruned, off: how far its blood has run, in pixels (its
       dash offset), act: 0..1 its activity, how much the neurons around it
       have just fired, tgt: the activity they call for right now}. */
    function vesselSegment(lo, hi) {
        var dx = hi.x - lo.x, dy = hi.y - lo.y, dl = Math.hypot(dx, dy) || 1, off = (rand() - .5) * dl * .5;
        var cx = (lo.x + hi.x) / 2 - dy / dl * off, cy = (lo.y + hi.y) / 2 + dx / dl * off;
        var pts = [], k = Math.max(6, Math.round(dl / 6));
        /* capillaries are winding: two waves ride on the arc, pinned at the junctions */
        var ph1 = rand() * 6.283, ph2 = rand() * 6.283, f1 = .8 + rand() * .9, f2 = 2.2 + rand() * 1.4;
        var a1 = dl * .085, a2 = dl * .035;
        for (var q = 0; q <= k; q++) {
            var u = q / k, v = 1 - u;
            var o = Math.pow(Math.max(0, Math.sin(3.1416 * u)), .8) *
                (a1 * Math.sin(6.283 * f1 * u + ph1) + a2 * Math.sin(6.283 * f2 * u + ph2));
            pts.push({
                x: v * v * lo.x + 2 * v * u * cx + u * u * hi.x - dy / dl * o,
                y: v * v * lo.y + 2 * v * u * cy + u * u * hi.y + dx / dl * o
            });
        }
        return {
            a: lo, b: hi, pts: pts, g: 0, baked: false, gone: false, on: false, rev: false, t0: 0, dur: dl / .17,
            off: 0, act: 0, tgt: 0
        };
    }
    function joinNodes(a, b, segments) {
        if (a.out && b.out) return;
        var lo = a.p < b.p ? a : b, hi = lo === a ? b : a;
        var segment = vesselSegment(lo, hi);
        segments.push(segment);
        lo.adj.push(segment);
        hi.adj.push(segment);
    }
    /* no blind ends: an inside node keeps at least two vessels */
    function pruneBlindEnds(nodes) {
        var changed = true;
        while (changed) {
            changed = false;
            nodes.forEach(function (n) {
                if (n.out) return;
                var live = n.adj.filter(function (e) { return !e.gone; });
                if (live.length === 1) { live[0].gone = true; changed = true; }
            });
        }
    }
    function buildVessels() {
        var mesh = vesselGrid(), grid = mesh.grid, segments = [], i, j;
        for (j = 0; j < mesh.rows; j++) for (i = 0; i < mesh.cols; i++) {
            if (i + 1 < mesh.cols) joinNodes(grid[j][i], grid[j][i + 1], segments);
            if (j + 1 < mesh.rows && (i + j) % 2 === 0) joinNodes(grid[j][i], grid[j + 1][i], segments);
        }
        pruneBlindEnds(mesh.nodes);
        vessels = segments.filter(function (e) { return !e.gone; });
        settleBloodFlow(mesh.nodes);
    }
    /* Blood pressure. Every inner junction settles at the mean of its
       neighbours, so none of them can be a source or a sink: blood never
       appears or vanishes at a junction. Each segment is then turned to run
       from its low-p end (a) to its high-p end (b). */
    function settleBloodFlow(nodes) {
        var inner = nodes.filter(function (n) { return !n.out; });
        for (var pass = 0; pass < 80; pass++) {
            inner.forEach(function (n) {
                var sum = 0, count = 0;
                n.adj.forEach(function (e) {
                    if (e.gone) return;
                    sum += (e.a === n ? e.b : e.a).p;
                    count++;
                });
                if (count) n.p = sum / count;
            });
        }
        vessels.forEach(function (e) {
            if (e.a.p <= e.b.p) return;
            var swap = e.a;
            e.a = e.b; e.b = swap;
            e.pts.reverse();
        });
    }
    /* The mesh exists from the start but stays unseen. A segment comes into
       view only where the network has grown next to it, and only from the end
       that touches a segment already in view: the vessels are discovered
       outward from the neurons instead of appearing across the whole canvas. */
    function revealVessels(now) {
        var seen = vessels.some(function (v) { return v.on; });
        var growing = vessels.filter(function (v) { return v.on && !v.baked; }).length;
        if (growing >= MAX_GROWING_VESSELS) return;
        var grown = neurons.filter(function (n) { return n.done && n.arrived; });
        /* a part of the mesh cut off from the rest gets its own start after a while */
        var seed = !seen || now - lastReveal > REVEAL_RESEED_MS;
        for (var i = 0; i < vessels.length && growing < MAX_GROWING_VESSELS; i++) {
            var v = vessels[i];
            if (v.on) continue;
            var L = v.pts.length - 1, a = v.pts[0], b = v.pts[L], mid = v.pts[L >> 1], da = 1e9, db = 1e9, near = false;
            grown.forEach(function (n) {
                da = Math.min(da, dist(n, a));
                db = Math.min(db, dist(n, b));
                if (dist(n, a) < REVEAL_RADIUS || dist(n, b) < REVEAL_RADIUS || dist(n, mid) < REVEAL_RADIUS) {
                    near = true;
                }
            });
            if (!near) continue;
            var fromA = v.a.adj.some(function (e) { return e !== v && e.on && e.g > REVEAL_FROM; });
            var fromB = v.b.adj.some(function (e) { return e !== v && e.on && e.g > REVEAL_FROM; });
            if (!fromA && !fromB && !seed) continue;
            /* it grows from the vessel it continues, or from its end nearest the neurons */
            v.on = true;
            v.t0 = now;
            v.rev = fromA ? false : fromB ? true : db < da;
            seed = false;
            lastReveal = now;
            growing++;
        }
    }

    /* ---------- Astrocytes ---------- */

    /* A few support cells in the deep plane, each next to a capillary and
       holding it with one end-foot. Drawn as a soft bush (a small body, short
       thick stubs, a cloud standing for their countless fine processes) so
       they never read as small neurons. */

    /* A free spot beside a random point of the vessel, or null: {c: the body's
       centre, p: the point of the vessel, nx, ny: unit normal toward the
       body, tx, ty: unit tangent of the vessel}. */
    function gliaSpotBeside(vessel) {
        var L = vessel.pts.length - 1;
        var i = Math.round(L * (.15 + rand() * .7)), p = vessel.pts[i], q = vessel.pts[Math.min(L, i + 1)];
        var tx = q.x - p.x, ty = q.y - p.y, tl = Math.hypot(tx, ty) || 1;
        var side = rand() < .5 ? -1 : 1, d = 34 + rand() * 50;
        var nx = -ty / tl * side, ny = tx / tl * side;
        var c = { x: p.x + nx * d + (rand() - .5) * 20, y: p.y + ny * d + (rand() - .5) * 20 };
        if (!insideCanvas(c, GLIA_EDGE_PX)) return null;
        if (astrocytes.some(function (g) { return dist(g, c) < 70; })) return null;
        if (neurons.some(function (n) { return dist(n, c) < n.r + 18; })) return null;
        return { c: c, p: p, nx: nx, ny: ny, tx: tx / tl, ty: ty / tl };
    }
    /* An astrocyte: {x, y, stubs: thick processes {cx, cy, x, y} (a control
       point and an end), puffs: the cloud, discs {x, y, r}, foot: the process
       that reaches the vessel {cx, cy, x, y, tx, ty}, g: 0..1 how far it has
       appeared, baked}. */
    function makeAstrocyte(spot) {
        var c = spot.c, stubs = [], puffs = [], a0 = rand() * 6.283, k = 5 + Math.floor(rand() * 2), j;
        for (j = 0; j < k; j++) {
            var a = a0 + j / k * 6.283 + (rand() - .5) * .5, l = 9 + rand() * 8, b = a + (rand() - .5) * 1.2;
            stubs.push({
                cx: c.x + Math.cos(b) * l * .55, cy: c.y + Math.sin(b) * l * .55,
                x: c.x + Math.cos(a) * l, y: c.y + Math.sin(a) * l
            });
        }
        for (j = 0; j < 12; j++) {
            var pa = rand() * 6.283, pd = Math.sqrt(rand()) * 24;
            puffs.push({ x: c.x + Math.cos(pa) * pd, y: c.y + Math.sin(pa) * pd, r: 6 + rand() * 5 });
        }
        /* the end-foot: one process reaches the vessel and spreads on its wall */
        var fx = spot.p.x + spot.nx * 5, fy = spot.p.y + spot.ny * 5;
        return {
            x: c.x, y: c.y, stubs: stubs, puffs: puffs, g: 0, baked: false,
            foot: {
                cx: (c.x + fx) / 2 + (rand() - .5) * 16, cy: (c.y + fy) / 2 + (rand() - .5) * 16,
                x: fx, y: fy, tx: spot.tx, ty: spot.ty
            }
        };
    }
    /* One more astrocyte beside a finished capillary, if a free spot turns up. */
    function spawnGlia() {
        var finished = vessels.filter(function (v) { return v.baked; });
        if (!finished.length) return;
        for (var tries = 0; tries < 20; tries++) {
            var spot = gliaSpotBeside(finished[Math.floor(rand() * finished.length)]);
            if (!spot) continue;
            astrocytes.push(makeAstrocyte(spot));
            return;
        }
    }

    /* ---------- Impulses ---------- */

    /* The two forms of an impulse (see the records in "Cell builders"). A hop
       impulse must not carry a route, not even an empty one: the route is what
       tells the two forms apart. */
    function hopImpulse(e, from, hops, dir, fast) {
        return { e: e, from: from, t: 0, hops: hops, dir: dir, fast: fast };
    }
    function routeImpulse(e, from, route, fast) {
        return { e: e, from: from, t: 0, route: route, fast: fast };
    }
    /* The axon an impulse leaving neuron n takes: not the one it came by
       (prev), only finished ones, never an inhibitory axon backwards. With a
       direction, the axon that best follows it, or none; without, any. */
    function nextAxon(n, dir, prev) {
        var options = n.adj.filter(function (e) { return e !== prev && e.g >= 1 && !(e.inh && e.a !== n); });
        if (!options.length) return null;
        if (!dir) return options[Math.floor(rand() * options.length)];
        var best = null, bestDot = .1;
        options.forEach(function (e) {
            var t = otherEnd(e, n), d = dist(t, n) || 1, dot = ((t.x - n.x) * dir.x + (t.y - n.y) * dir.y) / d;
            if (dot > bestDot) { bestDot = dot; best = e; }
        });
        return best;
    }
    /* An impulse has reached neuron to: it flashes and, if the impulse still has
       somewhere to go, passes it on (into the list out). */
    function relay(s, to, out) {
        to.h = 1;
        /* an interneuron answers through its own inhibitory axon */
        if (!s.route && to.inh) {
            var own = null;
            to.adj.forEach(function (e) { if (e.inh && e.a === to && e.g >= 1) own = e; });
            if (own) { out.push(hopImpulse(own, to, 1, null, s.fast)); return; }
        }
        if (s.route) {
            if (s.route.length) out.push(routeImpulse(s.route[0], to, s.route.slice(1), s.fast));
        } else if (s.hops > 1) {
            var next = nextAxon(to, s.dir, s.e);
            if (next) out.push(hopImpulse(next, to, s.hops - 1, s.dir, s.fast));
        }
    }
    function addSynapseFlash(e, now) {
        if (synapseFlashes.length < MAX_SYNAPSE_FLASHES) synapseFlashes.push({ e: e, t0: now });
    }
    /* Impulse s has reached the end of its axon (forward: it ran from a to b). */
    function arriveImpulse(s, forward, now, out) {
        var to = otherEnd(s.e, s.from);
        /* An inhibitory axon does the opposite of the others: its target goes
           quiet for a while and passes nothing on. A quiet neuron also
           ignores the ordinary impulses that reach it. */
        if (!s.route) {
            if (forward && s.e.inh) {
                to.q = now + QUIET_MS;
                addSynapseFlash(s.e, now);
                return;
            }
            if (to.q > now) return;
        }
        /* Forward, the axon ends at a synapse: the bouton releases, and a hop
           impulse waits out the synaptic delay before the neuron answers.
           Routed impulses keep their exact timing. */
        if (forward && s.e.den) {
            addSynapseFlash(s.e, now);
            if (!s.route && delayedImpulses.length < MAX_DELAYED_IMPULSES) {
                delayedImpulses.push({ s: s, to: to, at: now + SYN_MS });
                return;
            }
        }
        relay(s, to, out);
    }
    /* A few impulses on their own, every SPONTANEOUS_MS; a bigger network
       fires a few more at once. */
    function fireSpontaneous() {
        if (document.hidden || neurons.length < 3) return;
        var now = performance.now();
        /* a neuron silenced by an interneuron does not fire on its own either */
        var alive = neurons.filter(function (n) { return !(n.q > now) && n.adj.some(function (e) { return e.g >= 1; }); });
        if (!alive.length) return;
        for (var k = 0, count = 1 + Math.floor(alive.length / 30); k < count; k++) {
            var n = alive[Math.floor(rand() * alive.length)], e = nextAxon(n);
            if (e) impulses.push(hopImpulse(e, n, HOPS_SPONTANEOUS));
        }
    }

    /* ---------- Drawing ---------- */

    /* Every draw function takes the context it draws on as its first argument. */

    /* The points i0..i1 of P as the current path (not stroked). */
    function tracePath(c, P, i0, i1) {
        c.beginPath();
        c.moveTo(P[i0].x, P[i0].y);
        for (var i = i0 + 1; i <= i1; i++) c.lineTo(P[i].x, P[i].y);
    }
    function strokePath(c, P) {
        tracePath(c, P, 0, P.length - 1);
        c.stroke();
    }
    /* range: [first, last] point indexes */
    function strokeRange(c, P, range) {
        tracePath(c, P, range[0], range[1]);
        c.stroke();
    }
    /* A soft disc: rgb at the given alpha in the centre, transparent at the
       radius. */
    function glow(c, px, py, radius, rgb, alpha) {
        var g = c.createRadialGradient(px, py, 0, px, py, radius);
        g.addColorStop(0, 'rgba(' + rgb + ',' + alpha + ')');
        g.addColorStop(1, 'rgba(' + rgb + ',0)');
        c.fillStyle = g;
        c.beginPath();
        c.arc(px, py, radius, 0, 7);
        c.fill();
    }
    /* The path P drawn up to position upto (in points, fractions allowed), each
       segment with its own width, over a faint halo. col is its colour as
       "r,g,b"; k is the width from which a segment gets its full opacity. */
    function strokeTapered(c, P, upto, col, k) {
        var L = P.length - 1;
        upto = Math.min(L, upto);
        if (upto < .05) return;
        var mm = Math.floor(upto), q = upto - mm, i;
        var end = mm >= L ? null : {
            x: P[mm].x + (P[mm + 1].x - P[mm].x) * q,
            y: P[mm].y + (P[mm + 1].y - P[mm].y) * q,
            w: P[mm + 1].w
        };
        c.strokeStyle = 'rgba(' + COL_HALO + ',.13)';
        c.lineWidth = P[0].w + HALO_PAD;
        tracePath(c, P, 0, mm);
        if (end) c.lineTo(end.x, end.y);
        c.stroke();
        for (i = 1; i <= mm + 1; i++) {
            var p = i <= mm ? P[i] : end;
            if (!p) break;
            var w = p.w * Math.min(1, .3 + (upto - i + 1) * .25);
            c.lineWidth = w;
            c.strokeStyle = 'rgba(' + col + ',' + (.3 + .5 * Math.min(1, w / k)) + ')';
            c.beginPath();
            c.moveTo(P[i - 1].x, P[i - 1].y);
            c.lineTo(p.x, p.y);
            c.stroke();
        }
    }
    /* A bouton: a small glow with a white core. */
    function drawBouton(c, p, r, alpha) {
        c.save();
        c.globalAlpha *= alpha;
        glow(c, p.x, p.y, r * BOUTON_REACH, COL_BOUTON, .75);
        c.fillStyle = 'rgba(255,255,255,.9)';
        c.beginPath();
        c.arc(p.x, p.y, r * .6, 0, 7);
        c.fill();
        c.restore();
    }
    /* The spines of branch t, up to point index upto. */
    function drawSpines(c, t, upto) {
        if (!t.sp || !t.sp.length) return;
        c.lineWidth = .7;
        c.strokeStyle = 'rgba(' + COL_DENDRITE + ',.55)';
        c.beginPath();
        var heads = [];
        t.sp.forEach(function (q) {
            if (q.i > upto) return;
            var p = t.pts[q.i], hx = p.x + Math.cos(q.a) * q.l, hy = p.y + Math.sin(q.a) * q.l;
            c.moveTo(p.x, p.y);
            c.lineTo(hx, hy);
            heads.push(hx, hy);
        });
        c.stroke();
        c.fillStyle = 'rgba(' + COL_BOUTON + ',.6)';
        c.beginPath();
        for (var i = 0; i < heads.length; i += 2) {
            c.moveTo(heads[i] + .7, heads[i + 1]);
            c.arc(heads[i], heads[i + 1], .7, 0, 6.283);
        }
        c.fill();
    }
    function branchColour(n) {
        return n.inh ? COL_INHIBITORY : COL_DENDRITE;
    }
    /* Dendrites taper to a fine end, no bulb (boutons belong to axon
       terminals); they carry tiny spines along their length. One caught by
       the blade is drawn bent, live (drawSnag). */
    function drawDendrites(c, n) {
        n.td.forEach(function (t) {
            var fr = smoothstep((n.g - t.s) / (t.e - t.s)), L = t.pts.length - 1;
            if (fr <= 0 || t.snag) return;
            strokeTapered(c, t.pts, L * fr, branchColour(n), 1.8);
            drawSpines(c, t, L * fr);
        });
    }
    /* The closed outline of the body as the current path, around the origin. */
    function somaOutline(c, n) {
        var r = n.r, s = n.sh, L = s.length;
        c.beginPath();
        c.moveTo((s[L - 1].x + s[0].x) / 2 * r, (s[L - 1].y + s[0].y) / 2 * r);
        for (var i = 0; i < L; i++) {
            var q = s[(i + 1) % L];
            c.quadraticCurveTo(s[i].x * r, s[i].y * r, (s[i].x + q.x) / 2 * r, (s[i].y + q.y) / 2 * r);
        }
        c.closePath();
    }
    /* interneuron: a dark body with a pale rim, no bright nucleus */
    function fillInterneuronBody(c, r) {
        var g = c.createRadialGradient(0, 0, 0, 0, 0, r * 1.15);
        g.addColorStop(0, 'rgba(24,70,120,.9)');
        g.addColorStop(.6, 'rgba(54,140,205,.85)');
        g.addColorStop(1, 'rgba(150,205,240,.9)');
        c.fillStyle = g;
        c.fill();
        c.lineWidth = 1.1;
        c.strokeStyle = 'rgba(175,228,252,.85)';
        c.stroke();
    }
    /* the others: a body lit from the upper left, a fine rim and a bright nucleus */
    function fillPrincipalBody(c, r) {
        var g = c.createRadialGradient(-r * .3, -r * .35, 0, 0, 0, r * 1.5);
        g.addColorStop(0, 'rgba(225,245,255,.95)');
        g.addColorStop(.45, 'rgba(130,200,240,.8)');
        g.addColorStop(1, 'rgba(40,110,170,.7)');
        c.fillStyle = g;
        c.fill();
        c.lineWidth = .8;
        c.strokeStyle = 'rgba(200,238,255,.7)';
        c.stroke();
        c.fillStyle = 'rgba(245,252,255,.85)';
        c.beginPath();
        c.arc(-r * .15, -r * .1, Math.max(1, r * .28), 0, 7);
        c.fill();
    }
    /* A neuron: its dendrites as far as they have grown, then its body. T is
       the time in seconds, for the pulse of a body that is still swelling. */
    function drawNeuron(c, n, T) {
        drawDendrites(c, n);
        var k = smoothstep(n.sa);
        if (k <= 0) return;
        var pulse = n.done ? 1 : 1 + .12 * Math.sin(T * 5 + n.ph);
        var scale = (.6 + .4 * k) * pulse;
        c.save();
        c.globalAlpha *= k;
        c.translate(n.x, n.y);
        c.scale(scale, scale);
        glow(c, 0, 0, n.r * 3.8, COL_HALO, n.done ? .28 : .4);
        somaOutline(c, n);
        if (n.inh) fillInterneuronBody(c, n.r);
        else fillPrincipalBody(c, n.r);
        c.restore();
    }
    /* The dendrite of b that receives the axon's synapse, grown to fraction f. */
    function drawSynDendrite(c, e, f) {
        if (!e.den || e.den.snag) return;
        var L = e.den.pts.length - 1;
        strokeTapered(c, e.den.pts, L * f, branchColour(e.b), 1.8);
        drawSpines(c, e.den, L * f);
    }
    /* The axon itself, up to position upto (in points). */
    function drawAxon(c, e, upto) {
        strokeTapered(c, e.pts, upto, e.inh ? COL_INHIBITORY : COL_AXON, 2.5);
    }
    /* Myelin sleeves up to position upto: a matte, slightly wider cover over
       the axon, flat-ended, so the bare nodes between them stay the bright
       beads of the cable. */
    function drawMyelin(c, e, upto) {
        if (!e.my) return;
        var P = e.pts;
        c.save();
        c.lineCap = 'butt';
        c.strokeStyle = 'rgba(126,188,228,.36)';
        e.my.forEach(function (q) {
            if (q + MYELIN_SLEEVE > upto) return;
            /* q + 3: the middle of the sleeve gives its width */
            c.lineWidth = Math.max(P[q + 3].w + 3.2, MYELIN_MIN_W);
            tracePath(c, P, q, q + MYELIN_SLEEVE);
            c.stroke();
        });
        c.restore();
    }
    /* An axon that has reached its target: the receiving dendrite, the full
       axon, then its myelin and its collateral branches grown to fraction cg.
       A fibre caught by the blade is left out: drawSnag draws it bent. */
    function drawEdge(c, e, cg) {
        var last = e.pts.length - 1;
        drawSynDendrite(c, e, 1);
        if (!e.snag) {
            drawAxon(c, e, last);
            drawMyelin(c, e, cg * last);
        }
        /* synaptic bouton where the axon meets b's dendrite */
        if (e.den) drawBouton(c, e.pts[last], 1.5, 1);
        /* an inhibitory axon ends in a small basket of boutons around the body */
        if (e.bk) e.bk.forEach(function (p) { drawBouton(c, p, 1.1, .75); });
        drawCollaterals(c, e, cg);
    }
    /* The collateral branches of axon e grown to fraction cg, each ending in
       a terminal bouton. One caught by the blade, or still thrown after it
       tore, is left out: the lesion draws it live. */
    function drawCollaterals(c, e, cg) {
        e.col.forEach(function (t) {
            var fr = smoothstep((cg - t.s) / (t.e - t.s)), L = t.pts.length - 1;
            if (fr <= 0 || t.snag) return;
            strokeTapered(c, t.pts, L * fr, COL_DENDRITE, 1.8);
            /* axon branches end in terminal boutons */
            var tipAlpha = clamp01((cg - t.e) / .05);
            if (tipAlpha > 0) drawBouton(c, t.pts[L], t.tip ? t.tip.r : 1, tipAlpha);
        });
    }
    /* How far the dendrite that will hold axon e's synapse has grown: with
       the axon, from where its growth started (0, or the end of the stump
       it grows again from), or all of it when it grows back to its old one. */
    function denGrowth(e) {
        if (e.denKept) return 1;
        var g0 = e.g0 || 0;
        return clamp01((e.g - g0) / (1 - g0));
    }
    /* An axon still on its way to its target. Its collaterals have not
       started yet (cg is 0), save those it carried over from a torn half,
       which are grown already (see keptTwig). */
    function drawGrowingAxon(c, e) {
        var last = e.pts.length - 1;
        drawSynDendrite(c, e, denGrowth(e));
        if (!e.snag) drawAxon(c, e, last * e.g);
        drawCollaterals(c, e, e.cg);
        /* its growing tip */
        drawBouton(c, e.pts[Math.min(last, Math.floor(last * e.g))], 1.4, .8);
    }
    /* An impulse: a short comet at position at on path P (in points), its tail
       on side tailSide (1 or -1), scaled by size (1 when not given). */
    function drawImpulse(c, P, at, tailSide, size) {
        size = size || 1;
        var L = P.length - 1;
        function pointAt(v) {
            v = Math.max(0, Math.min(L, v));
            var i = Math.min(L - 1, Math.floor(v)), q = v - i;
            return { x: P[i].x + (P[i + 1].x - P[i].x) * q, y: P[i].y + (P[i + 1].y - P[i].y) * q };
        }
        for (var k = 7; k > 0; k--) {
            var p1 = pointAt(at + tailSide * k * .7), p2 = pointAt(at + tailSide * (k - 1) * .7);
            c.lineWidth = 2.6 * size * (1 - k / 8);
            c.strokeStyle = 'rgba(210,246,255,' + (1 - k / 8) + ')';
            c.beginPath();
            c.moveTo(p1.x, p1.y);
            c.lineTo(p2.x, p2.y);
            c.stroke();
        }
        var head = pointAt(at);
        glow(c, head.x, head.y, 11 * size, COL_IMPULSE, .75);
    }
    /* An impulse on axon e, at linear position at (in points). On a bare axon
       it is the comet above, unchanged. On a myelinated one it is the same
       comet, shown where saltatory conduction puts it: lingering at the
       nodes, a little larger there, and darting under the sleeves small and
       faint. */
    function drawAxonImpulse(c, e, at, tailSide, size) {
        if (!e.my) {
            drawImpulse(c, e.pts, at, tailSide, size);
            return;
        }
        var shown = saltatoryPosition(e, at), look = saltatoryLook(e, shown);
        c.save();
        c.globalAlpha *= look.alpha;
        drawImpulse(c, e.pts, shown, tailSide, size * look.size);
        c.restore();
    }
    /* A capillary, grown to fraction g: three soft strokes, wide to narrow. */
    function drawVessel(c, v, g) {
        var range = vesselRange(v, g);
        VESSEL_STROKES.forEach(function (s) {
            c.lineWidth = s[0];
            c.strokeStyle = 'rgba(' + s[1] + ',' + s[2] + ')';
            strokeRange(c, v.pts, range);
        });
    }
    /* An astrocyte at opacity k: cloud, stubs, end-foot, body. */
    function drawGlia(c, g, k) {
        var f = g.foot;
        c.save();
        c.globalAlpha *= k;
        g.puffs.forEach(function (p) { glow(c, p.x, p.y, p.r, '84,150,205', .16); });
        c.strokeStyle = 'rgba(110,175,225,.55)';
        c.lineWidth = 1.7;
        g.stubs.forEach(function (s) {
            c.beginPath();
            c.moveTo(g.x, g.y);
            c.quadraticCurveTo(s.cx, s.cy, s.x, s.y);
            c.stroke();
        });
        c.lineWidth = 1.2;
        c.strokeStyle = 'rgba(110,175,225,.45)';
        c.beginPath();
        c.moveTo(g.x, g.y);
        c.quadraticCurveTo(f.cx, f.cy, f.x, f.y);
        c.stroke();
        c.lineWidth = 2.6;
        c.strokeStyle = 'rgba(120,185,230,.5)';
        c.beginPath();
        c.moveTo(f.x - f.tx * 5, f.y - f.ty * 5);
        c.lineTo(f.x + f.tx * 5, f.y + f.ty * 5);
        c.stroke();
        c.fillStyle = 'rgba(120,185,230,.8)';
        c.beginPath();
        c.arc(g.x, g.y, 3.2, 0, 6.283);
        c.fill();
        c.restore();
    }

    /* ---------- Deep plane and baked layers ---------- */

    /* Out-of-focus things are drawn sharp into the scratch layer, then copied
       with a blur and a lower opacity (depth: one of the DEPTH presets):
       farBake() into deepLayer for good, farLive() onto the visible canvas
       for what is still growing.
       The two copies are not the same on purpose: farBake() works in device
       pixels under an identity transform, farLive() draws W x H under the
       device-pixel-ratio transform. Do not merge them. */
    function renderScratch(draw) {
        wipe(scratch);
        draw(scratch);
    }
    function farBake(depth, draw) {
        renderScratch(draw);
        deepLayer.save();
        deepLayer.setTransform(1, 0, 0, 1, 0, 0);
        deepLayer.filter = 'blur(' + (depth.blur * dpr) + 'px)';
        deepLayer.globalAlpha = depth.alpha;
        deepLayer.drawImage(scratch.canvas, 0, 0);
        deepLayer.restore();
    }
    function farLive(depth, draw) {
        renderScratch(draw);
        ctx.save();
        ctx.filter = 'blur(' + (depth.blur * dpr) + 'px)';
        ctx.globalAlpha = depth.alpha;
        ctx.drawImage(scratch.canvas, 0, 0, W, H);
        ctx.restore();
    }
    /* A finished neuron is drawn once into its layer and never again. */
    function bake(n) {
        if (n.far) farBake(DEPTH_NEURON[n.z || 1], function (c) { drawNeuron(c, n, 0); });
        else drawNeuron(sharpLayer, n, 0);
        n.baked = true;
    }
    /* Redraw both baked layers from the records: after a resize, or when
       something baked has to become live again. */
    function rebake() {
        wipe(sharpLayer);
        wipe(deepLayer);
        var bakedVessels = vessels.filter(function (v) { return v.baked; });
        if (bakedVessels.length) {
            farBake(DEPTH_VESSEL, function (c) { bakedVessels.forEach(function (v) { drawVessel(c, v, 1); }); });
        }
        var bakedGlia = astrocytes.filter(function (g) { return g.baked; });
        if (bakedGlia.length) {
            farBake(DEPTH_GLIA, function (c) { bakedGlia.forEach(function (g) { drawGlia(c, g, 1); }); });
        }
        axons.forEach(function (e) { if (e.baked) drawEdge(sharpLayer, e, 1); });
        neurons.forEach(function (n) { if (n.baked) bake(n); });
        /* The layers now hold the records as they are, caught fibres and
           branches still thrown left out: no baked copy has to be hidden any
           more (see blitSharp), and a branch whose throw is over is drawn
           from them again (see settleSweeps). */
        staleCopies = [];
        snags.forEach(function (s) { s.stale = false; });
        sweeps = sweeps.filter(function (w) { return !w.done; });
    }

    /* ---------- Lesion ---------- */

    /* Holding the middle button turns the pointer into a scalpel, which a
       thin gleam follows. A cell body it touches dies with all its axons,
       and the astrocytes it touches go too. A fibre it crosses (an axon, a
       side branch, a dendrite) is caught: carried a few pixels by the blade,
       bending around the caught point, it tears there with a spark (see
       catchFibre). Both torn halves are thrown along the blade's way: each
       curls into a hook whose tip points where the blade went, a gap opens
       between the tips, and they keep that shape for good (see sweepHalf).
       A half held by no cell body fades out; one still attached stays, its
       tip a small bright growth cone. A deep, blurred dendrite is cut at
       once and not thrown. A capillary, a soft tube, is cut at once: both
       cut ends pinch shut, its blood stops, a dark blot spreads where it
       was cut. Records are changed or taken out at once and only what moves
       or fades is drawn live, so the destruction is seen rather than
       instant.
       Regrowth, never while the button is held, one start every 300 to
       600 ms, each torn tip from its own end: an axon's half on its cell's
       side grows back toward its old target when that still lives, else
       toward a group cut off; its half on its target's side, held by its
       synapse, grows from its tip a new axon of that target; a torn
       dendrite grows back to its length. Groups no tip reached are then
       joined by new axons, from a waiting tip near the gap when there is
       one, around the cut when possible. */

    /* Adds item to a capped list. Returns the oldest item, dropped when the
       list was full, or null. */
    function pushCapped(list, item, cap) {
        list.push(item);
        return list.length > cap ? list.shift() : null;
    }
    function notRemoved(o) {
        return !o.removed;
    }
    /* Something baked changed: the layers are repainted (updateLesion). */
    function markRepaint(o) {
        if (o.baked) lesionDirty = true;
    }
    function removeRecord(o) {
        o.removed = true;
        markRepaint(o);
    }
    /* The last point of the path P, or null when P is not a path. */
    function endOf(P) {
        return P.length > 1 ? P[P.length - 1] : null;
    }

    /* Looks: how the remains of a fibre are drawn, {col, k, a}: its colour,
       the width from which it is fully opaque (as in strokeTapered) and its
       opacity. */
    function axonLook(e) {
        return { col: e.inh ? COL_INHIBITORY : COL_AXON, k: 2.5, a: 1 };
    }
    function twigLook() {
        return { col: COL_DENDRITE, k: 1.8, a: 1 };
    }
    /* a dendrite of n, at opacity alpha */
    function dendriteLook(n, alpha) {
        return { col: branchColour(n), k: 1.8, a: alpha };
    }
    /* A deep neuron's remains are drawn faint, without its blur. */
    function depthAlpha(n) {
        return n.far ? DEPTH_NEURON[n.z || 1].alpha : 1;
    }

    /* Ghosts: {t0, fade} (fading out from t0), plus either n, a dead neuron
       drawn as it was, or {parts, look, bulb}: pieces of fibre drawn as one,
       each {pts, from} (from: where its points were when it tore, see
       sweptPath; null when they do not move), bulb the point that carries a
       growth cone or null. */
    function addGhost(g, now, fade) {
        g.t0 = now;
        g.fade = fade;
        pushCapped(ghosts, g, MAX_GHOSTS);
    }
    /* The parts that are long enough to draw fade, if there is any. */
    function addPartsGhost(parts, look, bulb, now, fade) {
        var kept = parts.filter(function (q) { return q.pts.length > 1; });
        if (kept.length) addGhost({ parts: kept, look: look, bulb: bulb }, now, fade);
    }
    /* a piece of fibre that does not move */
    function still(P) {
        return { pts: P, from: null };
    }
    function addSpark(p, now) {
        pushCapped(sparks, { x: p.x, y: p.y, t0: now }, MAX_SPARKS);
    }

    /* Tearing. A fibre tears at a point, and each half is thrown along the
       blade's way, then stays as it was thrown: the points that move get
       their final place at once (the records hold it), and are drawn on
       their way there from where they were for SWEEP_MS (sweptPath). */

    /* The blade's speed, in pixels per millisecond, smoothed over its last
       moves; samples are the points of one move, which all come at now. */
    function trackBladeSpeed(samples, now) {
        var moved = 0, prev = bladeAt;
        samples.forEach(function (p) {
            if (prev) moved += dist(prev, p);
            prev = p;
        });
        if (bladeAt && now > bladeTime) bladeSpeed += (moved / (now - bladeTime) - bladeSpeed) * BLADE_SPEED_SMOOTH;
        bladeTime = now;
    }
    /* The blade moved from a to b: its direction of travel, unless it did
       not move. */
    function aimBlade(a, b) {
        var d = dist(a, b);
        if (d > 0) bladeDir = { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
    }
    /* How far the torn tips are thrown: the faster the blade, the further. */
    function sweepReach() {
        return Math.min(SWEEP_MAX_PX, Math.max(SWEEP_MIN_PX, bladeSpeed * SWEEP_PER_SPEED));
    }
    /* The points of P in view (up to cross.last) with the point where the
       blade crossed it inserted after P[cross.i]. */
    function withCrossing(P, cross) {
        return P.slice(0, cross.i + 1).concat([cross.p], P.slice(cross.i + 1, cross.last + 1));
    }
    /* A tear: {S, B, at, p, dir, reach, along}. S: the points of the fibre
       in view with the torn point inserted at index at (withCrossing); B:
       the same where the blade carried them (S itself when it was not
       caught); p: the torn point; dir: the blade's unit direction of
       travel; reach: how far the torn tips are thrown (0: not at all);
       along: the fibre's own unit direction there, from its start on. at
       is never 0 nor the last index: there is a point on either side. */
    function makeTear(S, B, at, dir, reach) {
        var a = S[at - 1], b = S[at + 1], d = dist(a, b);
        return {
            S: S, B: B, at: at, p: B[at], dir: dir, reach: reach,
            along: d > 0 ? { x: (b.x - a.x) / d, y: (b.y - a.y) / d } : { x: 0, y: 0 }
        };
    }
    /* Half P of a torn fibre, from what holds it (P[0]) to its torn tip
       (its last point), thrown: its last stretch, L long (SWEEP_LEN_PX, but
       never more than SWEEP_SHARE of the half, nor back past its point
       pin), moves in the blade's direction and draws back along the fibre
       (side -1: toward the fibre's start, 1: away from it), by
       (1 - s/L)² of the throw at a distance s from the tip: all of it at
       the tip, nothing at L, and the tip turns the way the blade went, as a
       hook. Then the stretch is made a curve again (smoothTail). Returns
       {pts, from}: its points as they stay, and as they were (null when
       nothing moves). P[0] never moves: L is shorter than the half. */
    function sweepHalf(P, tear, side, pin) {
        var len = pathLength(P), L = Math.min(SWEEP_LEN_PX, SWEEP_SHARE * len, pathLength(P.slice(pin)));
        if (!tear.reach || !(L > 0)) return { pts: P, from: null };
        var reach = Math.min(tear.reach, SWEEP_SLOPE * L), gap = TEAR_GAP_PX * reach / tear.reach;
        var ox = tear.dir.x * reach + tear.along.x * side * gap, oy = tear.dir.y * reach + tear.along.y * side * gap;
        var moved = P.slice(), last = P.length - 1, s = 0, j0 = last;
        for (var j = last; j >= 0; j--) {
            if (j < last) s += dist(P[j], P[j + 1]);
            if (s >= L) break;
            var f = (1 - s / L) * (1 - s / L);
            moved[j] = { x: P[j].x + ox * f, y: P[j].y + oy * f, w: P[j].w };
            j0 = j;
        }
        return { pts: smoothTail(moved, Math.max(0, j0 - 1)), from: P };
    }
    /* The stretch of P from its point j0 to its end made a curve, not a
       chain of kinks: one light pass of smoothing (each point moves halfway
       toward the middle of its two neighbours, as a Chaikin cut rounds a
       corner), then the points are spread evenly along it again, as many
       as before (respace). P[j0] and the end stay where they are. */
    function smoothTail(P, j0) {
        var out = P.slice(0, j0 + 1), last = P.length - 1;
        for (var j = j0 + 1; j < last; j++) {
            out.push({
                x: (P[j - 1].x + 2 * P[j].x + P[j + 1].x) / 4,
                y: (P[j - 1].y + 2 * P[j].y + P[j + 1].y) / 4,
                w: P[j].w
            });
        }
        out.push(P[last]);
        return respace(out, j0);
    }
    /* The points of P from j0 on spread evenly along the same line, as many
       as before, so a stretch the throw lengthened keeps a spacing close to
       the fibre's own. P[j0] and the end stay. */
    function respace(P, j0) {
        var Q = P.slice(j0), m = Q.length - 1, total = pathLength(Q);
        if (m < 2 || !(total > 0)) return P;
        var out = P.slice(0, j0 + 1), i = 0, s0 = 0;
        for (var k = 1; k < m; k++) {
            var want = total * k / m;
            while (i < m - 1 && s0 + dist(Q[i], Q[i + 1]) < want) {
                s0 += dist(Q[i], Q[i + 1]);
                i++;
            }
            var d = dist(Q[i], Q[i + 1]);
            out.push(d > 0 ? lerpPoint(Q[i], Q[i + 1], clamp01((want - s0) / d)) : Q[i]);
        }
        out.push(Q[m]);
        return out;
    }
    /* Points P as drawn at time now: on their way from where they were
       (from, as many points) when their fibre tore at t0, easing out; P
       itself once there, or when nothing moves. */
    function sweptPath(P, from, t0, now) {
        var k = easeOut((now - t0) / SWEEP_MS);
        if (!from || k >= 1) return P;
        return P.map(function (p, j) { return lerpPoint(from[j], p, k); });
    }
    /* Both halves of a tear, thrown, each from what holds it to its torn
       tip: near, on the side of the fibre's start (points 0..at of S), and
       far, reversed (its first point the fibre's far end), its point r
       being S[S.length - 1 - r]. un: the same before the blade carried
       them, for what leaves them (shiftAt). pin: see sweepHalf. */
    function tornHalves(tear, pin) {
        var at = tear.at;
        return {
            near: sweepHalf(tear.B.slice(0, at + 1), tear, -1, pin),
            far: sweepHalf(tear.B.slice(at).reverse(), tear, 1, 0),
            unNear: tear.S.slice(0, at + 1),
            unFar: tear.S.slice(at).reverse()
        };
    }
    /* The index in the far half of point j of the fibre torn (j beyond the
       tear: S holds it at j + 1); 0, its far end, for a point beyond what
       is in view, which does not move. */
    function farIndex(tear, j) {
        return Math.max(0, tear.S.length - 2 - j);
    }
    /* How far point j of a half moved, from before the blade caught it to
       where it stays. */
    function shiftAt(half, un, j) {
        return { x: half.pts[j].x - un[j].x, y: half.pts[j].y - un[j].y };
    }
    /* P moved by d, its first point exactly onto root when one is given (a
       fork must start exactly on a point of its parent, see forkIndex). */
    function shift(P, d, root) {
        return P.map(function (p, j) {
            if (j === 0 && root) return { x: root.x, y: root.y, w: p.w };
            return { x: p.x + d.x, y: p.y + d.y, w: p.w };
        });
    }
    /* Side branch q ({pts, root, tip}, see collateralsInView) of a torn
       half, now leaving it from its point root: it moves with that point.
       Returns {pts, from, root, tip}. */
    function carryTwig(q, root, half, un) {
        var d = shiftAt(half, un, root), moves = d.x || d.y;
        return { pts: moves ? shift(q.pts, d, null) : q.pts, from: moves ? q.pts : null, root: root, tip: q.tip };
    }

    /* What is in view, and where the blade can look for it. */

    /* The last point of axon e that is in view: all of it once it has
       arrived, its growing tip before. */
    function axonTip(e) {
        var last = e.pts.length - 1;
        return e.g >= 1 ? last : Math.floor(last * e.g);
    }
    /* The last point of branch t in view, its owner grown to growth (n.g
       for a dendrite, e.cg for a side branch), as drawDendrites and
       drawEdge draw it. */
    function branchTip(t, growth) {
        var fr = smoothstep((growth - t.s) / (t.e - t.s));
        return fr > 0 ? Math.floor((t.pts.length - 1) * fr) : 0;
    }
    /* The last point in view of the dendrite that holds axon e's synapse. */
    function synDendriteTip(e) {
        return Math.floor((e.den.pts.length - 1) * denGrowth(e));
    }
    /* the spines on the first count points of a branch */
    function keepSpines(sp, count) {
        return sp.filter(function (q) { return q.i < count; });
    }
    function pathBox(o) {
        return o.box || (o.box = boxOf(o.pts));
    }
    /* the bounding box of several things that have pts */
    function unionBox(parts) {
        var corners = [];
        parts.forEach(function (o) {
            var q = pathBox(o);
            corners.push({ x: q.x0, y: q.y0 }, { x: q.x1, y: q.y1 });
        });
        return boxOf(corners);
    }
    /* Everything axon e draws: its path, its side branches, the dendrite
       of its synapse. Kept in e.box; a change sets it back to null. */
    function edgeBox(e) {
        return e.box || (e.box = unionBox([{ pts: e.pts }].concat(e.col, e.den ? [e.den] : [])));
    }
    /* All the dendrites of n. Kept on the list itself, so a new list (every
       change makes one) comes without it. */
    function arborBox(n) {
        return n.td.box || (n.td.box = unionBox(n.td));
    }

    /* Forks. A fork starts exactly on a point of its parent (growBranch
       passes that point's own coordinates, and a tear moves both alike, see
       shift), which is how it is found. */

    /* The index of the point of branch t that branch f leaves from, or -1. */
    function forkIndex(f, t) {
        var s = f.pts[0];
        for (var j = 0; j < t.pts.length; j++) {
            if (t.pts[j].x === s.x && t.pts[j].y === s.y) return j;
        }
        return -1;
    }
    /* Every branch of list that leaves t, directly or from one of its own
       forks, as {f, j, direct}: j the point of t its line of forks leaves
       from. */
    function forksOf(list, t) {
        var out = [], open = [{ t: t, j: -1 }];
        function known(f) {
            return f === t || out.some(function (o) { return o.f === f; });
        }
        while (open.length) {
            var q = open.pop();
            list.forEach(function (f) {
                if (known(f)) return;
                var k = forkIndex(f, q.t);
                if (k < 0) return;
                var item = { f: f, j: q.j < 0 ? k : q.j, direct: q.j < 0 };
                out.push(item);
                open.push({ t: f, j: item.j });
            });
        }
        return out;
    }

    /* Sweeps: a branch record that tore (or a fork carried along with it)
       is drawn live while it is thrown: {rec, owner, key, pts, from, t0,
       look, sp, upto, tipR, cone, sweeping, done}. rec: the branch, whose
       pts already hold where it stays (rec.snag points here meanwhile, so
       neither the layers nor the blade take it); owner[key]: the list or
       the field that holds it; from: its points as they were; sp: the
       spines drawn on it; upto: its last point in view; tipR: the bouton
       its end carries (0: none); cone: the growth cone drawn at its end
       until the sweep is over (its sprout draws it then); done: over, and
       drawn as it stays until the layers are repainted with it. */
    function addSweep(w, now) {
        if (!w.from) return;
        var old = w.rec.snag;
        if (old && old.sweeping && sweeps.indexOf(old) >= 0) sweeps.splice(sweeps.indexOf(old), 1);
        w.pts = w.rec.pts;
        w.t0 = now;
        w.sweeping = true;
        w.done = false;
        w.rec.snag = w;
        var dropped = pushCapped(sweeps, w, MAX_SWEEPS);
        if (dropped) endSweep(dropped);
    }
    /* The branch is drawn from the records again, once they are repainted. */
    function endSweep(w) {
        if (w.rec.snag === w) w.rec.snag = null;
        w.done = true;
        markRepaint(w.owner);
    }
    /* Whether what a sweep draws is still there. */
    function sweepHeld(w) {
        var v = w.owner[w.key];
        return !w.owner.removed && (Array.isArray(v) ? v.indexOf(w.rec) >= 0 : v === w.rec);
    }
    /* Sweeps whose branch went are dropped, those over are ended. One over
       stays drawn until the repaint (rebake drops it), unless its owner is
       not baked: then the records already draw it every frame. */
    function settleSweeps(now) {
        sweeps = sweeps.filter(function (w) {
            if (!sweepHeld(w)) return false;
            if (!w.done && now - w.t0 >= SWEEP_MS) endSweep(w);
            return !w.done || !!w.owner.baked;
        });
    }

    /* Cutting. */

    /* The radius of the bouton drawn at the end of branch t of an owner
       grown to growth (drawCollaterals): only a side branch has one, once
       fully grown. 0: none. */
    function endBouton(t, key, growth) {
        return key === 'col' && clamp01((growth - t.e) / .05) > 0 ? (t.tip ? t.tip.r : 1) : 0;
    }
    /* A fork of a branch that tore (q, see forksOf) moves with the point it
       leaves from, by d (root: its exact new start, for a direct fork), so
       it never comes loose. One caught by the blade at the same time is
       carried along with it; else it is thrown with its parent (addSweep). */
    function moveFork(holder, key, q, d, root, growth, look, now) {
        if (!d.x && !d.y) return;
        var f = q.f, was = f.pts;
        f.pts = shift(was, d, root);
        f.box = null;
        f.torn = cutId;
        if (f.snag && !f.snag.sweeping) {
            f.snag.pts = shift(f.snag.pts, d, root);
            return;
        }
        addSweep({
            rec: f, owner: holder, key: key, from: was, look: look, sp: key === 'td' ? f.sp : [],
            upto: branchTip(f, growth), tipR: endBouton(f, key, growth), cone: 0
        }, now);
    }
    /* Branch t of holder[key] (a neuron's dendrites, or an axon's side
       branches) tears (tear, see makeTear). The half on its owner's side
       stays, thrown (tornHalves), with the forks that leave it; the half
       beyond and its forks, held by nothing, fade. holder[key] gets a new
       list without the branches that went, so none of them is referenced
       any more. cone: the growth cone drawn at the torn tip while it is
       thrown (0: none). */
    function tearBranch(holder, key, t, tear, growth, look, cone, now) {
        var list = holder[key], h = tornHalves(tear, 0), lost = [h.far], gone = [];
        forksOf(list, t).forEach(function (q) {
            if (q.j < tear.at) {
                moveFork(holder, key, q, shiftAt(h.near, h.unNear, q.j), q.direct ? h.near.pts[q.j] : null, growth, look, now);
                return;
            }
            var P = q.f.pts.slice(0, branchTip(q.f, growth) + 1);
            gone.push(q.f);
            lost.push(carryTwig({ pts: P }, farIndex(tear, q.j), h.far, h.unFar));
        });
        t.pts = h.near.pts;
        t.sp = keepSpines(t.sp, tear.at);
        t.box = null;
        t.torn = cutId;
        holder[key] = list.filter(function (f) { return gone.indexOf(f) < 0; });
        addSweep({
            rec: t, owner: holder, key: key, from: h.near.from, look: look, sp: key === 'td' ? t.sp : [],
            upto: t.pts.length - 1, tipR: endBouton(t, key, growth), cone: cone
        }, now);
        addPartsGhost(lost, look, null, now, DETACHED_FADE_MS);
    }
    /* A dendrite of n tears; a sharp one grows back from its torn tip
       (addSprout), a deep one is only shortened (its tear does not throw). */
    function tearDendrite(n, t, tear, now) {
        var len = pathLength(tear.S.slice(tear.at));
        tearBranch(n, 'td', t, tear, n.g, dendriteLook(n, depthAlpha(n)), n.far ? 0 : RETRACTION_BULB_R, now);
        markRepaint(n);
        if (!n.far) addSprout(n, t, tear.along, len, now);
    }
    /* A side branch of axon e tears: its half kept ends in a growth cone. */
    function tearCollateral(e, t, tear, now) {
        t.tip = { r: RETRACTION_BULB_R };
        tearBranch(e, 'col', t, tear, e.cg, twigLook(), 0, now);
        e.box = null;
        markRepaint(e);
    }
    /* The dendrite that holds axon e's synapse tears; the part beyond the
       tear, held by nothing, fades. Beyond the synapse only its tip goes:
       the half kept bends no further back than the synapse, which stays
       where the axon ends. Between the synapse and the cell body, the tear
       parts the synapse from its cell: the connection is lost
       (disconnectAxon), and the cell keeps its half of the dendrite, which
       grows back (addSprout). */
    function tearSynDendrite(e, tear, now) {
        var den = e.den, b = e.b, look = dendriteLook(b, 1), beyond = tear.at - 1 >= den.si;
        var h = tornHalves(tear, beyond ? den.si : 0);
        addPartsGhost([h.far], look, null, now, DETACHED_FADE_MS);
        if (beyond) {
            den.pts = h.near.pts;
            den.sp = keepSpines(den.sp, tear.at);
            den.box = null;
            den.torn = cutId;
            e.box = null;
            markRepaint(e);
            addSweep({
                rec: den, owner: e, key: 'den', from: h.near.from, look: look, sp: den.sp,
                upto: den.pts.length - 1, tipR: 0, cone: 0
            }, now);
            return;
        }
        disconnectAxon(e, now);
        var t = adoptDendrite(b, h.near.pts, keepSpines(den.sp, tear.at), now);
        if (!t) return;
        t.torn = cutId;
        addSweep({
            rec: t, owner: b, key: 'td', from: h.near.from, look: look, sp: t.sp,
            upto: t.pts.length - 1, tipR: 0, cone: b.far ? 0 : RETRACTION_BULB_R
        }, now);
        if (!b.far) addSprout(b, t, tear.along, pathLength(tear.S.slice(tear.at)), now);
    }
    /* The side branches of axon e in view, as {pts, root, tip, from}: root
       the point of e they leave from, tip the radius of their terminal
       bouton (0: none, see endBouton). Those an axon carried over from a
       torn half are grown, even while it grows (keptTwig). */
    function collateralsInView(e) {
        var last = e.pts.length - 1;
        return e.col.map(function (t) {
            return {
                pts: t.pts.slice(0, branchTip(t, e.cg) + 1), root: Math.round((t.u || 0) * last),
                tip: endBouton(t, 'col', e.cg), from: null
            };
        }).filter(function (q) { return q.pts.length > 1; });
    }
    /* Axon e tears (tear, see makeTear): it is no longer a connection, and
       both halves are thrown. The half on its cell's side becomes a stump
       that grows again toward a target (addStump). The half on its
       target's side, when the axon had arrived, is still held by its
       synapse: it becomes a stump of that target, which may grow from its
       tip a new axon of its own (see distalTarget); else it is held by
       nothing and fades. The side branches go with the half they leave
       from; the dendrite that held the synapse stays with its cell. */
    function tearAxon(e, tear, now) {
        removeRecord(e);
        var look = axonLook(e), h = tornHalves(tear, 0), near = [], far = [];
        collateralsInView(e).forEach(function (q) {
            if (q.root < tear.at) near.push(carryTwig(q, q.root, h.near, h.unNear));
            else far.push(carryTwig(q, farIndex(tear, q.root), h.far, h.unFar));
        });
        var branch = releaseSynDendrite(e, now);
        addStump({
            a: e.a, b: e.b, pts: h.near.pts, from: h.near.from, twigs: near, look: look,
            den: e.den, branch: branch, distal: false
        }, now);
        if (e.g < 1) {
            addPartsGhost([h.far].concat(far), look, null, now, DETACHED_FADE_MS);
            return;
        }
        addStump({
            a: e.b, b: null, pts: h.far.pts, from: h.far.from, twigs: far, look: look,
            den: null, branch: null, distal: true
        }, now);
    }
    /* Axon e goes with a cell the blade killed: it fades whole, with its
       side branches; the dendrite that held its synapse stays with its
       cell, if that one lives (releaseSynDendrite). */
    function dropAxon(e, now) {
        removeRecord(e);
        var parts = [still(e.pts.slice(0, axonTip(e) + 1))].concat(collateralsInView(e));
        addPartsGhost(parts, axonLook(e), null, now, DETACHED_FADE_MS);
        releaseSynDendrite(e, now);
    }
    /* Axon e loses its target (the dendrite of its synapse tore between
       the synapse and the cell body): the connection is gone and the whole
       axon is left as a stump, its tip where the synapse was. */
    function disconnectAxon(e, now) {
        removeRecord(e);
        addStump({
            a: e.a, b: e.b, pts: e.pts.slice(0, axonTip(e) + 1), from: null, twigs: collateralsInView(e),
            look: axonLook(e), den: null, branch: null, distal: false
        }, now);
    }
    /* The dendrite that held the synapse of a lost axon e belongs to the
       cell that received it: the part in view stays with it (adoptDendrite).
       Returns the branch it became, or null. */
    function releaseSynDendrite(e, now) {
        if (!e.den) return null;
        var P = e.den.pts.slice(0, synDendriteTip(e) + 1);
        return adoptDendrite(e.b, P, keepSpines(e.den.sp, P.length), now);
    }
    /* Dendrite P of a lost connection becomes one of n's own branches,
       already grown (its growth window lies behind n.g). A dead or
       unfinished cell cannot keep it: it fades. Returns the branch, or
       null. */
    function adoptDendrite(n, P, spines, now) {
        if (P.length < 2) return null;
        if (n.removed || !n.done) {
            addPartsGhost([still(P)], dendriteLook(n, 1), null, now, DETACHED_FADE_MS);
            return null;
        }
        var t = { pts: P, sp: spines, s: n.g - 1, e: n.g, tip: null };
        n.td = n.td.concat([t]);
        markRepaint(n);
        return t;
    }
    /* A neuron the blade touched: it dies, and every axon that starts or
       ends at it goes with it. A deep one is gone at once: its ghost would
       have to be blurred like it. */
    function killNeuron(n, now) {
        removeRecord(n);
        if (!n.far) addGhost({ n: n }, now, SOMA_DEATH_MS);
        n.adj.forEach(function (e) { if (!e.removed) dropAxon(e, now); });
    }
    /* A capillary leaves the mesh: its junctions forget it, so that nothing
       is revealed from it any more. */
    function removeVessel(v) {
        removeRecord(v);
        [v.a, v.b].forEach(function (node) {
            node.adj = node.adj.filter(function (s) { return s !== v; });
        });
    }
    /* Vessel ghosts: {body, pinch, reach, t0}, one piece of a cut
       capillary, P ordered toward its cut end: body, the part drawn whole,
       and pinch, the end that pinches shut, reach long, resampled finely
       for its taper. Too short a piece is not kept. */
    function addVesselPiece(P, now) {
        var len = pathLength(P);
        if (P.length < 2 || !(len > 0)) return;
        var pinchLen = Math.min(PINCH_PX, len / 2), tail = trimStart(P, len - pinchLen);
        if (tail.length < 2) return;
        var pinch = resample(tail, PINCH_STEP);
        pushCapped(vesselGhosts, { body: trimEnd(P, pinchLen), pinch: pinch, reach: pathLength(pinch), t0: now },
            MAX_VESSEL_GHOSTS);
    }

    /* Catching. A fibre the blade crosses is not cut at once: the crossing
       point is caught and follows the blade's tip, the fibre bending around
       it, until the blade has carried it SNAG_TEAR_PX or SNAG_MS has passed
       (a fast blade tears it sooner), or the cut ends. Then it tears there
       (tearFibre). While caught it is drawn live and bent (drawSnag), and
       its baked copy is hidden (blitSharp).
       A snag: {kind, rec, owner, body, look, pts, at, dir, fall, sp, from,
       to, tipR, t0, pull, due, stale, copy}. kind: 'axon', 'twig' (a side
       branch), 'dendrite' or 'synapse' (the dendrite of an axon's synapse);
       rec: the axon or branch caught (rec.snag points back here); owner: the
       axon or neuron that holds it; body: the cell body it starts from, or
       null; pts: its points in view with the caught point inserted at index
       at (withCrossing); dir: the blade's direction when it caught it; fall:
       how much each point follows the caught one (0..1); sp: its spines, as
       indexes into pts; from, to: the stretch that bends, with a point to
       spare on each side; tipR: the terminal bouton of a side branch, 0 for
       none; pull: how far the blade carries the caught point; due: it must
       tear; stale: the baked layer still holds the fibre as it was; copy:
       what hides that copy (fibreCopy). */

    /* How much each point of P follows the caught point P[at]: a raised
       cosine over SNAG_SPAN_PX of fibre on each side, shorter on a side that
       ends sooner on what holds it, so that never moves: pins.lo before the
       caught point (the cell body at 0), pins.hi after it (-1: nothing). */
    function snagFalloff(P, at, pins) {
        var s = [0];
        for (var i = 1; i < P.length; i++) s.push(s[i - 1] + dist(P[i - 1], P[i]));
        var before = Math.min(SNAG_SPAN_PX, s[at] - s[pins.lo]);
        var after = pins.hi >= 0 ? Math.min(SNAG_SPAN_PX, s[pins.hi] - s[at]) : SNAG_SPAN_PX;
        return s.map(function (v, j) {
            var d = Math.abs(v - s[at]), span = j < at ? before : after;
            /* d < span: span is above 0 here */
            return d < span ? .5 + .5 * Math.cos(Math.PI * d / span) : 0;
        });
    }
    /* What holds a caught fibre on either side of its caught point (see
       snagFalloff): its cell body at 0; the synapse at the end of an axon
       that has arrived; the synapse on a dendrite, on whichever side of
       the caught point it is (in pts, a point after the caught one is one
       further on); a synapse not in view yet holds nothing. */
    function snagPins(s) {
        var last = s.pts.length - 1;
        if (s.kind === 'axon') return { lo: 0, hi: s.owner.g >= 1 ? last : -1 };
        if (s.kind !== 'synapse') return { lo: 0, hi: -1 };
        var si = s.rec.si < s.at ? s.rec.si : s.rec.si + 1;
        if (si < s.at) return { lo: si, hi: -1 };
        return { lo: 0, hi: si <= last ? si : -1 };
    }
    /* The segment of a spine of P, for hiding it. */
    function spineSegment(P, q) {
        var p = P[q.i];
        return { x0: p.x, y0: p.y, x1: p.x + Math.cos(q.a) * q.l, y1: p.y + Math.sin(q.a) * q.l };
    }
    /* What hides the baked copy of the points i0..i1 of a caught fibre: that
       stretch, as wide as its halo or its myelin, its spines and the
       terminal bouton of a side branch, all left out inside the cell body
       it starts from (hiding them there would cut into the body). */
    function fibreCopy(s, i0, i1) {
        var P = s.pts;
        while (s.body && i0 < i1 && dist(P[i0], s.body) < s.body.r) i0++;
        return {
            pts: P.slice(i0, i1 + 1),
            w: Math.max(P[0].w + HALO_PAD, MYELIN_MIN_W) + ERASE_MARGIN_PX,
            spines: s.sp.filter(function (q) { return q.i >= i0 && q.i <= i1; })
                .map(function (q) { return spineSegment(P, q); }),
            tip: s.tipR && i1 === P.length - 1 ? { x: P[i1].x, y: P[i1].y, r: s.tipR * BOUTON_REACH } : null
        };
    }
    /* the stretch of a caught fibre that bends: the points that follow,
       and one more on each side */
    function bendRange(s) {
        var j0 = s.at, j1 = s.at;
        s.fall.forEach(function (f, j) {
            if (f <= 0) return;
            j0 = Math.min(j0, j);
            j1 = Math.max(j1, j);
        });
        s.from = Math.max(0, j0 - 1);
        s.to = Math.min(s.pts.length - 1, j1 + 1);
    }
    /* s, filled in by the caller with kind, rec, owner, body and look, is
       caught where cross is; tip is the blade's tip. false: too many are
       caught already, the caller tears it at once (tearAtOnce). A side
       branch's spines are never drawn (drawCollaterals): none is kept. */
    function catchFibre(s, cross, tip, now) {
        if (snags.length >= MAX_SNAGS) return false;
        var i = cross.i, spines = s.kind === 'twig' ? [] : (s.rec.sp || []);
        s.pts = withCrossing(s.rec.pts, cross);
        s.at = i + 1;
        s.dir = bladeDir;
        s.fall = snagFalloff(s.pts, s.at, snagPins(s));
        s.sp = spines.filter(function (q) { return q.i <= cross.last; }).map(function (q) {
            return { i: q.i > i ? q.i + 1 : q.i, a: q.a, l: q.l };
        });
        bendRange(s);
        s.tipR = s.tipR || 0;
        s.t0 = now;
        s.stale = !!s.owner.baked;
        /* exactly the stretch drawSnag draws again, bent */
        s.copy = s.stale ? fibreCopy(s, s.from, s.to) : null;
        s.due = pullSnag(s, tip);
        s.rec.snag = s;
        snags.push(s);
        return true;
    }
    /* The caught point follows the blade's tip, no further than the tear
       distance: it is dragged the way the blade went since it crossed the
       fibre. Returns whether the fibre has to tear. */
    function pullSnag(s, tip) {
        var x = s.pts[s.at], dx = tip.x - x.x, dy = tip.y - x.y, d = Math.hypot(dx, dy);
        var k = d > SNAG_TEAR_PX ? SNAG_TEAR_PX / d : 1;
        s.pull = { x: dx * k, y: dy * k };
        return d >= SNAG_TEAR_PX;
    }
    /* The way a caught fibre was dragged: toward the blade's tip, or, when
       the blade has hardly moved on since it caught it, the way it went
       then. A unit vector. */
    function dragDirection(s) {
        var d = Math.hypot(s.pull.x, s.pull.y);
        return d >= 1 ? { x: s.pull.x / d, y: s.pull.y / d } : s.dir;
    }
    /* Point j of a caught fibre, where the blade has carried it. */
    function bentPoint(s, j) {
        var p = s.pts[j], f = s.fall[j];
        return f ? { x: p.x + s.pull.x * f, y: p.y + s.pull.y * f, w: p.w } : p;
    }
    /* Whether what a snag caught is still there: nothing else took it out
       meanwhile (a cell that died, an axon torn, a parent branch torn). */
    function snagValid(s) {
        var o = s.owner;
        if (o.removed) return false;
        if (s.kind === 'dendrite') return o.td.indexOf(s.rec) >= 0;
        if (s.kind === 'twig') return o.col.indexOf(s.rec) >= 0;
        if (s.kind === 'synapse') return o.den === s.rec;
        return true;
    }
    /* The snag lets go of its fibre. Its baked copy, if the layers still
       hold one, stays hidden until they are repainted: the record has
       changed, so that repaint is on its way. */
    function releaseSnag(s) {
        s.rec.snag = null;
        if (s.stale) pushCapped(staleCopies, fibreCopy(s, 0, s.pts.length - 1), MAX_STALE_COPIES);
    }
    /* The fibre tears where it was caught, bent as the blade carried it,
       and both halves are thrown the way it was dragged. */
    function tearFibre(s, now) {
        releaseSnag(s);
        if (!snagValid(s)) return;
        var B = s.pts.map(function (p, j) { return bentPoint(s, j); });
        applyTear(s, makeTear(s.pts, B, s.at, dragDirection(s), sweepReach()), now);
    }
    /* A fibre the blade crosses that cannot be caught (too many are
       already, or it is out of focus) tears at once where it was crossed,
       thrown the way the blade goes. A deep one is not thrown: blurred, it
       is only shortened. s: as for catchFibre. */
    function tearAtOnce(s, cross, now) {
        var S = withCrossing(s.rec.pts, cross);
        applyTear(s, makeTear(S, S, cross.i + 1, bladeDir, s.owner.far ? 0 : sweepReach()), now);
    }
    /* A spark marks the tear, then each kind of fibre tears its own way. */
    function applyTear(s, tear, now) {
        addSpark(tear.p, now);
        if (s.kind === 'axon') tearAxon(s.owner, tear, now);
        else if (s.kind === 'twig') tearCollateral(s.owner, s.rec, tear, now);
        else if (s.kind === 'synapse') tearSynDendrite(s.owner, tear, now);
        else tearDendrite(s.owner, s.rec, tear, now);
    }
    /* Tears the caught fibres that are due (all of them when all is set).
       Tearing one may take out another: tearFibre checks. Returns whether
       any tore; the caller then sweeps (sweepLesion). */
    function tearDue(now, all) {
        var due = snags.filter(function (s) { return all || s.due || now - s.t0 >= SNAG_MS; });
        if (!due.length) return false;
        snags = snags.filter(function (s) { return due.indexOf(s) < 0; });
        due.forEach(function (s) { tearFibre(s, now); });
        return true;
    }
    /* Every caught fibre follows the blade's new tip. */
    function carrySnags(tip, now) {
        snags.forEach(function (s) { if (pullSnag(s, tip)) s.due = true; });
        return tearDue(now, false);
    }
    function dropLostSnags() {
        snags = snags.filter(function (s) {
            if (snagValid(s)) return true;
            releaseSnag(s);
            return false;
        });
    }

    /* Whether o tore during the cut going on: its torn end was thrown
       ahead along the blade's own way, and the blade passes over it. */
    function tornNow(o) {
        return o.torn === cutId;
    }

    /* Everything the blade, from a to b, comes within reach of or crosses.
       Records are only marked removed here; sweepLesion takes them out.
       Each returns whether anything was hit. */
    function cutNeurons(a, b, now) {
        var hit = false;
        neurons.forEach(function (n) {
            if (n.removed || pointSegDist(n, a, b) >= n.r + CUT_REACH) return;
            killNeuron(n, now);
            hit = true;
        });
        return hit;
    }
    /* An axon crossed is caught whole; else its side branches and the
       dendrite of its synapse may be. */
    function cutAxons(a, b, now) {
        var hit = false;
        axons.forEach(function (e) {
            if (e.removed || !boxNear(edgeBox(e), a, b, 0)) return;
            var last = axonTip(e), cross = e.snag ? null : firstCrossing(a, b, e.pts, 0, last);
            if (cross) {
                cross.last = last;
                var s = { kind: 'axon', rec: e, owner: e, body: e.a, look: axonLook(e) };
                if (!catchFibre(s, cross, b, now)) tearAtOnce(s, cross, now);
                hit = true;
                return;
            }
            var twigs = cutCollaterals(e, a, b, now);
            var synapse = cutSynDendrite(e, a, b, now);
            if (twigs || synapse) hit = true;
        });
        return hit;
    }
    /* Side branches not grown yet are out of view (branchTip 0), save
       those a growing axon carried over from a torn half (keptTwig). */
    function cutCollaterals(e, a, b, now) {
        var hit = false;
        e.col.slice().forEach(function (t) {
            if (t.snag || tornNow(t) || e.col.indexOf(t) < 0 || !boxNear(pathBox(t), a, b, 0)) return;
            var last = branchTip(t, e.cg), cross = firstCrossing(a, b, t.pts, 0, last);
            if (!cross) return;
            cross.last = last;
            /* its terminal bouton, when drawCollaterals shows it */
            var tipR = last === t.pts.length - 1 ? endBouton(t, 'col', e.cg) : 0;
            var s = { kind: 'twig', rec: t, owner: e, body: null, look: twigLook(), tipR: tipR };
            if (!catchFibre(s, cross, b, now)) tearAtOnce(s, cross, now);
            hit = true;
        });
        return hit;
    }
    function cutSynDendrite(e, a, b, now) {
        var den = e.den;
        if (!den || den.snag || tornNow(den) || !boxNear(pathBox(den), a, b, 0)) return false;
        var last = synDendriteTip(e), cross = firstCrossing(a, b, den.pts, 0, last);
        if (!cross) return false;
        cross.last = last;
        var s = { kind: 'synapse', rec: den, owner: e, body: e.b, look: dendriteLook(e.b, 1) };
        if (!catchFibre(s, cross, b, now)) tearAtOnce(s, cross, now);
        return true;
    }
    /* The dendrites of the living neurons. A deep neuron's are out of
       focus: they are cut at once, not dragged nor thrown. */
    function cutDendrites(a, b, now) {
        var hit = false;
        neurons.forEach(function (n) {
            if (n.removed || !n.td.length || !boxNear(arborBox(n), a, b, 0)) return;
            n.td.slice().forEach(function (t) {
                if (t.snag || tornNow(t) || n.td.indexOf(t) < 0 || !boxNear(pathBox(t), a, b, 0)) return;
                var last = branchTip(t, n.g), cross = firstCrossing(a, b, t.pts, 0, last);
                if (!cross) return;
                cross.last = last;
                var s = { kind: 'dendrite', rec: t, owner: n, body: n, look: dendriteLook(n, 1) };
                if (n.far || !catchFibre(s, cross, b, now)) tearAtOnce(s, cross, now);
                hit = true;
            });
        });
        return hit;
    }
    /* A stump is not a record: crossed, it tears at once, thrown the way
       the blade goes. */
    function cutStumps(a, b, now) {
        var hit = false;
        stumps.forEach(function (s) {
            if (tornNow(s) || !boxNear(pathBox(s), a, b, 0)) return;
            var cross = firstCrossing(a, b, s.pts, 0, s.pts.length - 1);
            if (!cross) return;
            cross.last = s.pts.length - 1;
            var S = withCrossing(s.pts, cross);
            tearStump(s, makeTear(S, S, cross.i + 1, bladeDir, sweepReach()), now);
            hit = true;
        });
        return hit;
    }
    /* Stump s tears: its half on what holds it stays, thrown, with the side
       branches that leave it; the rest, held by nothing, fades. */
    function tearStump(s, tear, now) {
        var h = tornHalves(tear, 0), kept = [], lost = [h.far];
        addSpark(tear.p, now);
        s.twigs.forEach(function (q) {
            if (q.root < tear.at) kept.push(carryTwig(q, q.root, h.near, h.unNear));
            else lost.push(still(q.pts));
        });
        addPartsGhost(lost, s.look, null, now, DETACHED_FADE_MS);
        s.pts = h.near.pts;
        s.from = h.near.from;
        s.t0 = now;
        s.twigs = kept;
        s.box = null;
        s.torn = cutId;
        s.readyAt = Math.max(s.readyAt, now + STUMP_WAIT_MS);
    }
    /* Only the part of a capillary in view can be cut. It is cut at the
       crossing: both pieces pinch shut and fade, a blot marks the cut. */
    function cutVessels(a, b, now) {
        var hit = false;
        vessels.forEach(function (v) {
            if (v.removed || v.g <= 0 || !boxNear(pathBox(v), a, b, 0)) return;
            var range = vesselRange(v, v.g), cross = firstCrossing(a, b, v.pts, range[0], range[1]);
            if (!cross) return;
            removeVessel(v);
            addVesselPiece(v.pts.slice(range[0], cross.i + 1).concat([cross.p]), now);
            addVesselPiece(v.pts.slice(cross.i + 1, range[1] + 1).reverse().concat([cross.p]), now);
            pushCapped(blots, { x: cross.p.x, y: cross.p.y, t0: now }, MAX_BLOTS);
            addSpark(cross.p, now);
            hit = true;
        });
        return hit;
    }
    function cutAstrocytes(a, b) {
        var hit = false;
        astrocytes.forEach(function (g) {
            if (g.removed || pointSegDist(g, a, b) >= GLIA_REACH) return;
            removeRecord(g);
            hit = true;
        });
        return hit;
    }
    /* Bodies first: an axon of a neuron that dies is not caught as well.
       The calls are kept apart so that none is skipped by a hit. */
    function cutAcross(a, b, now) {
        var hitCells = cutNeurons(a, b, now);
        var hitAxons = cutAxons(a, b, now);
        var hitDendrites = cutDendrites(a, b, now);
        var hitStumps = cutStumps(a, b, now);
        var hitTissue = cutVessels(a, b, now);
        var hitGlia = cutAstrocytes(a, b);
        return hitCells || hitAxons || hitDendrites || hitStumps || hitTissue || hitGlia;
    }

    /* The rest of an impulse's planned route stops before the first axon
       that is gone. */
    function trimRoute(s) {
        if (!s.route) return;
        for (var i = 0; i < s.route.length; i++) {
            if (s.route[i].removed) { s.route = s.route.slice(0, i); return; }
        }
    }
    /* Impulses on a lost axon vanish, so do those waiting at a lost synapse
       or for a dead neuron, and the flashes of lost boutons. */
    function sweepImpulses() {
        impulses = impulses.filter(function (s) { return !s.e.removed; });
        impulses.forEach(trimRoute);
        delayedImpulses = delayedImpulses.filter(function (p) { return !p.to.removed && !p.s.e.removed; });
        delayedImpulses.forEach(function (p) { trimRoute(p.s); });
        synapseFlashes = synapseFlashes.filter(function (q) { return !q.e.removed; });
    }
    /* A neuron that was waiting for an axon the blade cut would never grow
       its dendrites: with nothing left on its way to it, it counts as
       arrived (it may still be reached again by regrowth). */
    function releaseStranded(n) {
        if (n.arrived || !n.done) return;
        if (!n.adj.some(function (e) { return e.b === n; })) n.arrived = true;
    }
    /* The single references to a neuron: let go of the dead ones. The
       pointer chain goes on from the nearest neuron that can still send an
       axon; with none, the next movement starts a new network. */
    function settleReferences() {
        if (nucleus && nucleus.removed) nucleus = null;
        if (origin && origin.removed) {
            origin = nearestNeuron(origin, Infinity, function (n) { return n.done && !n.inh; });
        }
    }
    /* A stump whose cell died fades; one whose old target died will look
       for another. Sprouts whose branch changed or went are dropped. */
    function settleRegrowth(now) {
        stumps = stumps.filter(function (s) {
            if (s.a.removed) { fadeStump(s, now); return false; }
            if (s.b && s.b.removed) s.b = null;
            return true;
        });
        sprouts = sprouts.filter(sproutValid);
    }
    /* Takes every record the blade marked out of the lists that hold it,
       and lets go of everything that still pointed at one. */
    function sweepLesion(now) {
        neurons = neurons.filter(notRemoved);
        axons = axons.filter(notRemoved);
        vessels = vessels.filter(notRemoved);
        astrocytes = astrocytes.filter(notRemoved);
        neurons.forEach(function (n) {
            n.adj = n.adj.filter(notRemoved);
            if (n.par && n.par.removed) n.par = null;
            releaseStranded(n);
        });
        sweepImpulses();
        settleReferences();
        dropLostSnags();
        settleRegrowth(now);
    }

    /* The samples of a move (browsers coalesce several into one event), so
       that a fast stroke cuts along its whole path. */
    function bladeSamples(ev) {
        var list = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
        return (list.length ? list : [ev]).map(function (sample) { return pointerPos(sample); });
    }
    /* The cut line is kept, more coarsely, for regrowth to go around it. */
    function markScar(p) {
        var stroke = scar[scar.length - 1], last = stroke[stroke.length - 1];
        if (!last || dist(last, p) >= SCAR_STEP) stroke.push({ x: p.x, y: p.y });
    }
    /* Each sample moves the blade on: what it crosses is caught, and the
       fibres already caught follow its tip. */
    function cutAlong(ev, now) {
        var hit = false, samples = bladeSamples(ev);
        trackBladeSpeed(samples, now);
        samples.forEach(function (p) {
            cutTrail.push({ x: p.x, y: p.y, t: now, start: !bladeAt });
            if (bladeAt) aimBlade(bladeAt, p);
            if (cutAcross(bladeAt || p, p, now)) hit = true;
            if (carrySnags(p, now)) hit = true;
            bladeAt = p;
            markScar(p);
        });
        if (hit) sweepLesion(now);
    }
    /* A middle press: the pointer stops being a pointer (no rest, no
       seeding, no insistence) for as long as it cuts. */
    function beginCut(ev, now) {
        releasePointer();
        cutting = true;
        cutId++;
        bladeAt = null;
        bladeSpeed = 0;
        bladeTime = now;
        scar.push([]);
        cutAlong(ev, now);
    }
    /* Whatever is still caught tears. The layers are repainted on the next
       frame (updateLesion), and regrowth starts a moment later; every stump
       that can grow gets another chance, even one that found no target
       after an earlier cut; groups no torn tip reaches are joined later
       still, or soon when no tip is waiting. The last blade position closes
       the cut line, which markScar keeps more coarsely. */
    function endCut(now) {
        if (bladeAt) scar[scar.length - 1].push({ x: bladeAt.x, y: bladeAt.y });
        cutting = false;
        bladeAt = null;
        if (tearDue(now, true)) sweepLesion(now);
        stumps.forEach(function (s) { s.idle = s.a.inh; });
        regrowing = true;
        nextRegrow = now + REGROW_FIRST_MS;
        fallbackAt = now + (stumps.some(function (s) { return !s.idle; }) ? REGROW_FALLBACK_MS : REGROW_FIRST_MS);
    }

    /* Regrowth. */

    /* Stumps: {a, b, pts, from, t0, twigs, look, den, branch, distal,
       readyAt, idle, box, torn}: a torn half of an axon still attached to a
       living cell a, drawn live, its tip a growth cone; it grows again
       from that tip (growFromStump). pts: from what holds it to its tip,
       thrown since t0 from where it was (from, see sweptPath); twigs: the
       side branches on it, {pts, from, root, tip} (see carryTwig). distal
       false: the half on a's side, b its old target (null once dead), den
       the dendrite that held its synapse and branch the branch of b it
       became, for the axon to grow back onto it. distal true: the half on
       the target's side, held by its synapse: a is that target, which grows
       from its tip a new axon of its own (distalTarget). readyAt: it grows
       from then on; idle: no target was found for it (the group
       reconnection may still use it), or a is an interneuron, which never
       sends an ordinary axon: the half then simply stays. Callers give all
       but t0, torn (see the branch record), readyAt and idle. */
    function addStump(s, now) {
        if (s.pts.length < 2) return;
        s.t0 = now;
        s.torn = cutId;
        s.readyAt = now + STUMP_WAIT_MS + rand() * STUMP_WAIT_SPREAD_MS;
        s.idle = s.a.inh;
        var dropped = pushCapped(stumps, s, MAX_STUMPS);
        if (dropped) fadeStump(dropped, now);
    }
    /* A stump that lost its cell, or made room for a newer one, fades
       where it stays. */
    function fadeStump(s, now) {
        var parts = [still(s.pts)].concat(s.twigs.map(function (q) { return still(q.pts); }));
        addPartsGhost(parts, s.look, endOf(s.pts), now, STUMP_FADE_MS);
    }
    /* Sprouts: {n, t, base, path, look, readyAt, t0}: torn dendrite t of n
       growing back from its tip (path, from that tip), drawn live until
       done; base: t.pts when it tore (if that changes, or t or n goes, the
       sprout is dropped); t0: 0 until it starts. The new part carries no
       spines. along: the dendrite's own direction where it tore, len: the
       length it lost. */
    function addSprout(n, t, along, len, now) {
        var P = t.pts, tip = P[P.length - 1], prev = P[P.length - 2];
        var path = sproutPath(tip, Math.atan2(tip.y - prev.y, tip.x - prev.x), Math.atan2(along.y, along.x), len);
        if (path.length < 2) return;
        pushCapped(sprouts, {
            n: n, t: t, base: t.pts, path: path, look: dendriteLook(n, 1),
            readyAt: now + STUMP_WAIT_MS + rand() * STUMP_WAIT_SPREAD_MS, t0: 0
        }, MAX_SPROUTS);
    }
    /* The way a torn dendrite grows back, len long, from its tip: first on
       the way the tip points (the blade's way), turning gently back to the
       way the dendrite ran before (home) over SPROUT_TURN_SHARE of it,
       wandering a little as growBranch does, and tapering to a fine end. */
    function sproutPath(tip, from, home, len) {
        var n = Math.round(len / BRANCH_STEP), P = [tip];
        if (n < 1) return P;
        var turn = Math.atan2(Math.sin(home - from), Math.cos(home - from));
        var w0 = Math.max(0, tip.w - SPROUT_TIP_W), x = tip.x, y = tip.y, wander = 0;
        for (var i = 1; i <= n; i++) {
            wander += (rand() - .5) * SPROUT_WOBBLE;
            var an = from + turn * smoothstep(i / (n * SPROUT_TURN_SHARE)) + wander;
            x += Math.cos(an) * BRANCH_STEP;
            y += Math.sin(an) * BRANCH_STEP;
            P.push({ x: x, y: y, w: w0 * Math.pow(1 - i / n, 1.3) + SPROUT_TIP_W });
        }
        return P;
    }
    function sproutValid(s) {
        return !s.n.removed && s.n.td.indexOf(s.t) >= 0 && s.t.pts === s.base;
    }
    /* A sprout that has grown back becomes its branch again. */
    function finishSprouts(now) {
        sprouts = sprouts.filter(function (s) {
            if (!sproutValid(s)) return false;
            if (!s.t0 || now - s.t0 < SPROUT_MS) return true;
            s.t.pts = s.base.concat(s.path.slice(1));
            s.t.box = null;
            s.n.td.box = null;
            markRepaint(s.n);
            return false;
        });
    }

    /* The groups of neurons linked by axons, in either direction: lists of
       neurons. */
    function claimNeighbours(n, k, group) {
        n.adj.forEach(function (e) {
            var o = otherEnd(e, n);
            if (o.grp >= 0) return;
            o.grp = k;
            group.push(o);
        });
    }
    function networkGroups() {
        var groups = [];
        neurons.forEach(function (n) { n.grp = -1; });
        neurons.forEach(function (n) {
            if (n.grp >= 0) return;
            var group = [n];
            n.grp = groups.length;
            for (var i = 0; i < group.length; i++) claimNeighbours(group[i], n.grp, group);
            groups.push(group);
        });
        return groups;
    }
    /* The same rule as for every ordinary axon: never from an interneuron. */
    function canSendAxon(n) {
        return n.done && n.arrived && !n.inh && n !== nucleus;
    }
    function canReceiveAxon(n) {
        return n.done && n !== nucleus;
    }
    function crossesScar(a, b) {
        return scar.some(function (stroke) { return crossesPolyline(a, b, stroke); });
    }
    function byDistance(p, q) {
        return p.d - q.d;
    }
    /* Of routes {from, to} sorted nearest first: the first whose straight
       path avoids the cut; else simply the nearest, to go around later. null
       when there is none. */
    function pickRoute(sorted) {
        return sorted.slice(0, REGROW_CANDIDATES).find(function (p) { return !crossesScar(p.from, p.to); }) ||
            sorted[0] || null;
    }
    /* The synapse a stump s grows to on b: back onto its old dendrite when
       b is its old target and still carries it, synapse included; else a
       new one, as link() makes it. {sy, den, kept}. */
    function stumpSynapse(s, b, tip) {
        var t = s.branch;
        if (t && b === s.b && !t.snag && b.td.indexOf(t) >= 0 && t.pts.length - 1 > s.den.si) {
            b.td = b.td.filter(function (o) { return o !== t; });
            markRepaint(b);
            var at = t.pts[s.den.si];
            return { sy: { x: at.x, y: at.y, r: 1 }, den: { pts: t.pts, sp: t.sp, si: s.den.si }, kept: true };
        }
        var sy = synapsePoint(tip, b, [], null);
        return { sy: sy, den: synDendrite(b, sy), kept: false };
    }
    /* Scales the widths along P so that it starts at width w. */
    function matchWidth(P, w) {
        var k = w / P[0].w;
        P.forEach(function (p) { p.w *= k; });
    }
    /* The point REGROW_LEAD_PX ahead of the tip of P, the way the tip
       points; the tip itself when its last segment has no length. */
    function leadPoint(P) {
        var tip = P[P.length - 1], prev = P[P.length - 2], d = dist(prev, tip);
        if (!(d > 0)) return { x: tip.x, y: tip.y };
        return { x: tip.x + (tip.x - prev.x) / d * REGROW_LEAD_PX, y: tip.y + (tip.y - prev.y) / d * REGROW_LEAD_PX };
    }
    /* Side branch q of a stump, as a branch of the axon of last + 1 points
       it grows into: already grown (its growth window lies before cg 0, so
       it is drawn even while the axon grows), leaving the axon where it
       left the stump. */
    function keptTwig(q, last) {
        return { pts: q.pts, s: -2, e: -1, sp: [], tip: q.tip ? { r: q.tip } : null, u: q.root / last };
    }
    /* Stump s grows again from its tip to b. Its path is the stump's own
       points, then a fresh one from the tip: it first goes on the way the
       tip points (a lead point through which axonPath runs), then curves to
       b. Its growth starts where the stump ends, so the stump is not drawn
       again from where it is held. The side branches the stump carried stay
       on it; new ones only sprout beyond. b keeps the incoming axon it may
       still have. The caller takes s out of the stumps. */
    function growFromStump(s, b) {
        var a = s.a, tip = endOf(s.pts), end = stumpSynapse(s, b, tip);
        /* r 0: the lead point is never dropped as lying inside a cell body */
        var fresh = axonPath({ x: tip.x, y: tip.y, r: 0 }, end.sy, [leadPoint(s.pts)]);
        matchWidth(fresh, tip.w);
        var pts = s.pts.concat(fresh.slice(1)), last = pts.length - 1, kept = s.pts.length - 1;
        var e = makeEdge(a, b, pts, pathLength(pts) || 1, end.den);
        e.g = e.g0 = kept / last;
        e.denKept = end.kept;
        growCollaterals(e);
        e.col = s.twigs.map(function (q) { return keptTwig(q, last); })
            .concat(e.col.filter(function (t) { return Math.round(t.u * last) >= kept; }));
        addMyelin(e);
        registerEdge(e);
        var keep = b.par;
        b.par = keep || e;
        a.h = 1;
    }
    /* Whether an axon already joins a and b, either way. */
    function linkedTo(a, b) {
        return a.adj.some(function (e) { return !e.removed && otherEnd(e, a) === b; });
    }
    /* Where the half s on a target's side grows to: a new axon of its owner
       s.a, toward the nearest neuron that can take it and is not linked to
       it yet, never an interneuron; one cut off from the owner's group (the
       far side of the cut) first. null when there is none. */
    function distalTarget(s) {
        var owner = s.a, tip = endOf(s.pts);
        networkGroups();
        var routes = neurons.filter(function (n) {
            return n !== owner && canReceiveAxon(n) && !n.inh && !linkedTo(owner, n);
        }).map(function (n) {
            return { b: n, d: dist(tip, n), away: n.grp !== owner.grp };
        }).sort(byDistance).slice(0, REGROW_CANDIDATES);
        var best = routes.find(function (p) { return p.away; }) || routes[0];
        return best ? best.b : null;
    }
    /* Where the half s on a cell's side grows to: its old target if it can
       still take an axon; else the nearest neuron of another group, never
       an interneuron, by pickRoute's rules. null when there is none. */
    function stumpTarget(s) {
        if (s.b && canReceiveAxon(s.b)) return s.b;
        var tip = endOf(s.pts);
        networkGroups();
        var routes = neurons.filter(function (n) { return n.grp !== s.a.grp && canReceiveAxon(n) && !n.inh; })
            .map(function (n) { return { b: n, from: tip, to: n, d: dist(tip, n) }; })
            .sort(byDistance);
        var best = pickRoute(routes);
        return best ? best.b : null;
    }
    /* false: s could not grow now (its cell is busy, or there is nowhere
       to go: it turns idle). */
    function regrowStump(s, now) {
        if (!canSendAxon(s.a)) {
            s.readyAt = now + REGROW_MIN_MS;
            return false;
        }
        var b = s.distal ? distalTarget(s) : stumpTarget(s);
        if (!b) {
            s.idle = true;
            return false;
        }
        stumps.splice(stumps.indexOf(s), 1);
        growFromStump(s, b);
        return true;
    }
    /* Starts the regrowth that has waited longest among the stumps and the
       torn dendrites that are ready. Returns whether one started. */
    function startRegrowth(now) {
        var ready = stumps.filter(function (s) { return !s.idle && s.readyAt <= now; })
            .concat(sprouts.filter(function (s) { return !s.t0 && s.readyAt <= now; }))
            .sort(function (p, q) { return p.readyAt - q.readyAt; });
        for (var i = 0; i < ready.length; i++) {
            if (ready[i].path) {
                ready[i].t0 = now;
                return true;
            }
            if (regrowStump(ready[i], now)) return true;
        }
        return false;
    }
    /* An idle stump of a whose tip is nearer to b than a is: the new axon
       starts from it rather than from the cell body. */
    function idleStumpOf(a, b) {
        var d = dist(a, b);
        return stumps.find(function (s) { return s.idle && s.a === a && dist(endOf(s.pts), b) < d; }) || null;
    }
    /* {a, b, s, from, to, d}: an axon from a to b, from the tip of idle
       stump s when there is one, d its distance. */
    function routeFrom(a, b) {
        var s = idleStumpOf(a, b), from = s ? endOf(s.pts) : a;
        return { a: a, b: b, s: s, from: from, to: b, d: dist(from, b) };
    }
    /* Every route that could join group to the healthy (largest) group.
       The healthy side reaches out whenever it can. */
    function regrowthPairs(group, healthy) {
        var pairs = [];
        group.forEach(function (y) {
            healthy.forEach(function (x) {
                if (canSendAxon(x) && canReceiveAxon(y)) pairs.push(routeFrom(x, y));
                else if (canSendAxon(y) && canReceiveAxon(x)) pairs.push(routeFrom(y, x));
            });
        });
        return pairs;
    }
    /* A new axon, grown like any other; b keeps the incoming axon it may
       still have. */
    function reconnect(a, b) {
        var keep = b.par;
        link(a, b, []);
        b.par = keep || b.par;
        a.h = 1;
    }
    /* The fallback: one new axon toward the nearest group still cut off.
       false: there is none left, or none that can be reached. */
    function regrowOnce() {
        var groups = networkGroups();
        if (groups.length < 2) return false;
        var healthy = groups.reduce(function (p, q) { return q.length > p.length ? q : p; });
        var pairs = [];
        groups.forEach(function (g) {
            if (g !== healthy) pairs = pairs.concat(regrowthPairs(g, healthy));
        });
        var best = pickRoute(pairs.sort(byDistance));
        if (!best) return false;
        if (best.s) {
            stumps.splice(stumps.indexOf(best.s), 1);
            growFromStump(best.s, best.b);
        } else {
            reconnect(best.a, best.b);
        }
        return true;
    }

    /* The sharp layer, without the baked copies of the fibres that are
       caught, or that were cut and are not repainted yet: the copy goes
       through the scratch layer, where they are erased. */
    function blitSharp() {
        var copies = staleCopies.concat(snags.filter(function (s) { return s.stale; })
            .map(function (s) { return s.copy; }));
        if (!copies.length) {
            blit(sharpLayer);
            return;
        }
        wipe(scratch);
        scratch.drawImage(sharpLayer.canvas, 0, 0, W, H);
        scratch.save();
        scratch.globalCompositeOperation = 'destination-out';
        scratch.strokeStyle = 'rgba(0,0,0,1)';
        scratch.fillStyle = 'rgba(0,0,0,1)';
        copies.forEach(function (o) { eraseCopy(scratch, o); });
        scratch.restore();
        blit(scratch);
    }
    function eraseCopy(c, o) {
        if (o.pts.length > 1) {
            c.lineWidth = o.w;
            strokePath(c, o.pts);
        }
        if (o.spines.length) {
            c.lineWidth = SPINE_ERASE_W;
            c.beginPath();
            o.spines.forEach(function (q) {
                c.moveTo(q.x0, q.y0);
                c.lineTo(q.x1, q.y1);
            });
            c.stroke();
        }
        if (o.tip) {
            c.beginPath();
            c.arc(o.tip.x, o.tip.y, o.tip.r, 0, 7);
            c.fill();
        }
    }

    /* ---------- Input ---------- */

    /* The position of a pointer event on the canvas */
    function pointerPos(ev) {
        var r = canvasEl.getBoundingClientRect();
        return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    }
    /* Every sample of the move (browsers coalesce several into one event)
       feeds the trail, the insistence grid and the distance travelled. */
    function recordSamples(ev, now) {
        var list = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
        (list.length ? list : [ev]).forEach(function (sample) {
            var p = pointerPos(sample);
            pointerTrail.push({ x: p.x, y: p.y, t: now });
            heatAdd(p, now);
            if (doneCount() < neuronBudget || nucleus) {
                var last = lastTracePoint;
                if (!last || dist(last, p) >= 4) {
                    if (last) traceLen += dist(last, p);
                    lastTracePoint = p;
                }
            }
        });
    }
    /* p: the new position; pointer still holds the previous one */
    function updatePointerVelocity(p) {
        if (!pointer) return;
        pointerVel.x = pointerVel.x * .6 + (p.x - pointer.x) * .4;
        pointerVel.y = pointerVel.y * .6 + (p.y - pointer.y) * .4;
    }
    /* Moving more than 12 px away ends the rest, and freezes the neuron that
       was swelling there. */
    function updateRestPoint(p) {
        if (restPoint && dist(restPoint, p) <= 12) return;
        restPoint = { x: p.x, y: p.y };
        restMs = 0;
        if (nucleus) commitNucleus();
    }
    /* A pointer moving fast enough fires the neurons it passes, in its direction. */
    function fireAlongMotion(p, now) {
        var speed = Math.hypot(pointerVel.x, pointerVel.y);
        if (speed > 1.2) {
            var dir = { x: pointerVel.x / speed, y: pointerVel.y / speed };
            neurons.forEach(function (n) {
                if (!n.arrived || n.sa < 1 || now < n.cd || now < n.q || dist(n, p) > 85) return;
                var e = nextAxon(n, dir);
                if (e) {
                    impulses.push(hopImpulse(e, n, HOPS_DIRECTED, dir));
                    n.cd = now + 350;
                    n.h = Math.max(n.h, .7);
                }
            });
        }
    }
    /* The middle button's share of a move. It returns whether the move
       belongs to it, and then the ordinary handling is skipped. A middle
       button pressed or released while another one is held comes as a move
       (ev.button then names it). Held since it was pressed elsewhere, it is
       neither a cut nor an ordinary stroke: the move is ignored. */
    function handleCutMove(ev, now) {
        var held = !!(ev.buttons & MIDDLE_BUTTONS_BIT);
        if (cutting && !held) endCut(now);
        if (!held) return false;
        if (cutting) cutAlong(ev, now);
        else if (ev.button === MIDDLE_BUTTON) beginCut(ev, now);
        return true;
    }
    /* The order matters: the velocity needs the previous position, and the
       rest point is settled before anything fires. */
    function onMove(ev) {
        var now = performance.now();
        if (handleCutMove(ev, now)) return;
        recordSamples(ev, now);
        var p = pointerPos(ev);
        updatePointerVelocity(p);
        pointer = p;
        updateRestPoint(p);
        fireAlongMotion(p, now);
    }
    function onDown(ev) {
        if (ev.button === MIDDLE_BUTTON) {
            /* no autoscroll, no paste: the middle button cuts here */
            ev.preventDefault();
            if (!cutting) beginCut(ev, performance.now());
            return;
        }
        if (ev.button > 0) return;
        var p = pointerPos(ev);
        echo(p, performance.now());
        if (ev.pointerType === 'mouse') return;
        /* touch and pen send no move before they land: the rest starts here */
        pointer = p;
        restPoint = { x: p.x, y: p.y };
        restMs = 0;
        resetTrace();
    }
    /* The pointer is no longer a pointer: it left, or it became a blade. */
    function releasePointer() {
        if (nucleus) commitNucleus();
        resetTrace();
        pointer = null;
        restPoint = null;
        restMs = 0;
        pointerVel = { x: 0, y: 0 };
    }
    /* leaving the area also ends a cut */
    function onLeave() {
        if (cutting) endCut(performance.now());
        releasePointer();
    }
    /* A finger or a pen that lifts has left; a mouse button released has
       not. Releasing the middle button ends the cut and nothing else. */
    function onUp(ev) {
        if (ev.button === MIDDLE_BUTTON) {
            if (cutting) endCut(performance.now());
            return;
        }
        if (ev.pointerType !== 'mouse') onLeave();
    }
    /* The compatibility mouse events of a middle press: the browser would
       autoscroll on mousedown and may paste on the click. */
    function preventMiddleDefault(ev) {
        if (ev.button === MIDDLE_BUTTON) ev.preventDefault();
    }

    /* ---------- Layout ---------- */

    /* The network size follows the canvas area (one neuron per
       AREA_PER_NEURON), so a long pointer line never uses up the budget of
       a big screen. */
    function budgetFor(width, height) {
        return Math.max(MIN_BUDGET, Math.min(MAX_BUDGET, Math.round(width * height / AREA_PER_NEURON)));
    }
    /* Neurons are not moved and the capillary mesh is not rebuilt on resize:
       only the layers and the budget follow. */
    function resize() {
        var r = canvasEl.getBoundingClientRect();
        W = r.width;
        H = r.height;
        isNarrow = W < NARROW_WIDTH;
        allLayers.forEach(sizeCtx);
        neuronBudget = budgetFor(W, H);
        rebake();
    }
    function onResize() {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(guarded(resize), 150);
    }

    /* ---------- Main loop: update steps ---------- */

    /* frame() calls these in a fixed order, and that order is part of the
       behaviour: each step may read what the previous ones just changed. */

    function updateFps(dt) {
        fps += (1000 / Math.max(1, dt) - fps) * .05;
    }

    /* The capillary mesh starts spreading once the network has some body. */
    function growVessels(now) {
        if (canBlur && !isNarrow && !vesselsBuilt && doneCount() >= 10) {
            vesselsBuilt = true;
            buildVessels();
        }
        if (vesselsBuilt && now > nextReveal) {
            nextReveal = now + 350;
            revealVessels(now);
        }
        vessels.forEach(function (v) {
            if (v.baked || !v.on) return;
            v.g = clamp01((now - v.t0) / v.dur);
            if (v.g >= 1) {
                farBake(DEPTH_VESSEL, function (c) { drawVessel(c, v, 1); });
                v.baked = true;
            }
        });
    }
    /* Astrocytes settle along the finished capillaries, one at a time. */
    function growAstrocytes(now, dt) {
        var wanted = Math.min(40, Math.round(.25 * neuronBudget));
        if (canBlur && !isNarrow && astrocytes.length < wanted && now > nextGlia) {
            nextGlia = now + 600 + rand() * 700;
            spawnGlia();
        }
        astrocytes.forEach(function (g) {
            if (g.baked) return;
            g.g = Math.min(1, g.g + dt / 1800);
            if (g.g >= 1) {
                farBake(DEPTH_GLIA, function (c) { drawGlia(c, g, 1); });
                g.baked = true;
            }
        });
    }
    function growTissue(now, dt) {
        growVessels(now);
        growAstrocytes(now, dt);
    }

    /* Neurovascular coupling (functional hyperaemia, what functional MRI
       reads): blood runs faster in the capillaries beside neurons that have
       just fired, a second or two later. */

    /* The flash level that says a neuron has just fired. A flash fades per
       frame, so on a faster screen it is over sooner and a look every
       COUPLING_MS would miss most firings: the level is lowered so that it
       stands for the same quarter of a second at any frame rate. */
    function strongFlash() {
        return Math.pow(FLASH_STRONG, Math.min(FLASH_RESCALE_MAX, fps / FLASH_STRONG_FPS));
    }
    /* The activity the neurons call for, for every capillary in view. Only
       the neurons that have just fired are kept, once, before the capillaries
       are gone through. This is the only part that looks at the neurons: it
       runs every COUPLING_MS, never every frame. */
    function senseActivity() {
        var strong = strongFlash();
        var firing = neurons.filter(function (n) { return n.h > strong; });
        vessels.forEach(function (v) {
            if (v.g > 0) v.tgt = activityTarget(v, firing);
        });
    }
    /* The activity of capillary v follows what was called for, slowly, and
       falls more slowly than it rises: that lag is the delay of real tissue.
       Its blood then runs dt further, the faster the more active it is. */
    function advanceBlood(v, dt) {
        var tau = v.tgt > v.act ? ACTIVITY_RISE_MS : ACTIVITY_FALL_MS;
        v.act += (v.tgt - v.act) * (1 - Math.exp(-dt / tau));
        v.off += dt * BLOOD_SPEED * (1 + BLOOD_GAIN * v.act);
    }
    /* No capillaries (a narrow screen, no canvas filter, or a network still
       too small): nothing to do. */
    function updateBloodFlow(now, dt) {
        if (!vessels.length) return;
        if (now > nextCoupling) {
            nextCoupling = now + COUPLING_MS;
            senseActivity();
        }
        vessels.forEach(function (v) {
            if (v.g > 0) advanceBlood(v, dt);
        });
    }

    /* Resting next to a neuron that cannot swell: it fires instead, now and then.
       The first finished neuron within 50 px is taken, not the nearest. */
    function chargeNearby(now) {
        var near = neurons.find(function (n) { return n.done && dist(n, restPoint) < 50; });
        if (!near || near.q > now || now - lastCharge <= 450) return;
        lastCharge = now;
        near.h = 1;
        var e = nextAxon(near);
        if (e) impulses.push(hopImpulse(e, near, HOPS_SPONTANEOUS));
    }
    /* The pointer at rest: after a moment a neuron hatches or swells there. */
    function updateResting(now, dt) {
        if (!pointer || !restPoint) return;
        restMs += dt;
        if (!nucleus && restMs > REST_BEFORE_NUCLEUS_MS && !startNucleus()) chargeNearby(now);
        if (nucleus) {
            /* keeps growing while the pointer rests, up to the maximum size */
            var swollen = NUCLEUS_START_R + Math.max(0, restMs - REST_BEFORE_NUCLEUS_MS) / 4000 * 22;
            nucleus.r = Math.min(nucleusMaxR(), Math.max(nucleus.r0 || 0, swollen));
            nucleus.sa = Math.min(1, nucleus.sa + dt / SOMA_FADE_MS);
        }
    }
    /* The moving pointer seeds neurons: the first one after 70 px, the next
       ones every seedEvery px. */
    function seedAlongPointer(now, full) {
        if (!pointer || nucleus || full || now - lastCommit <= 180) return;
        if (!origin) {
            if (traceLen > 70 && isFreeSpot(pointer, 50)) {
                var first = makeNeuron(pointer.x, pointer.y, 5 + rand() * 2);
                neurons.push(first);
                rootNeuron(first);
                resetTrace();
                lastCommit = now;
            }
        } else if (traceLen > seedEvery) {
            commitOnPath(now);
        }
    }
    /* The network colonises the canvas by itself, faster after a click. */
    function growOnItsOwn(now, full, boost) {
        if (full || !neurons.some(function (n) { return n.done; }) || now <= nextGrow) return;
        var growing = neurons.filter(function (n) { return n.done && (!n.arrived || n.g < .35); }).length;
        if (growing < (boost ? 14 : 6)) colonize();
        nextGrow = now + (boost ? BOOST_COLONISE_MS + rand() * BOOST_COLONISE_SPREAD_MS :
            COLONISE_MS + rand() * COLONISE_SPREAD_MS);
    }
    /* A caught fibre held too long tears even when the blade stops. What a
       lesion changed was baked: the layers are repainted, at most every
       CUT_REBAKE_MS while the blade moves, and at once when it stops (after
       the throws and the sprouts that just finished, so they never blink).
       Then, never while the button is held, one regrowth starts at a time:
       a stump or a torn dendrite that is ready; when none is waiting any
       more, the groups still cut off are joined, one new axon at a time;
       when none is left, the cut line is forgotten. The stumps that found
       no target stay as they are, until a later cut gives them another
       chance (endCut). */
    function updateLesion(now) {
        if (cutting && tearDue(now, false)) sweepLesion(now);
        settleSweeps(now);
        finishSprouts(now);
        if (lesionDirty && (!cutting || now - lastLesionBake >= CUT_REBAKE_MS)) {
            lesionDirty = false;
            lastLesionBake = now;
            rebake();
        }
        if (cutting || now < nextRegrow) return;
        if (startRegrowth(now)) {
            nextRegrow = now + REGROW_MIN_MS + rand() * REGROW_SPREAD_MS;
            return;
        }
        if (!regrowing || now < fallbackAt || stumps.some(function (s) { return !s.idle; })) return;
        nextRegrow = now + REGROW_MIN_MS + rand() * REGROW_SPREAD_MS;
        if (!regrowOnce()) {
            regrowing = false;
            scar = [];
        }
    }
    /* While the pointer moves, impulses run toward the newest neuron along the
       chain of incoming axons (up to three of them). */
    function emitTowardOrigin(now) {
        if (!origin || !origin.par || !pointer) return;
        if (Math.hypot(pointerVel.x, pointerVel.y) <= .8 || now - lastEmit <= 650) return;
        lastEmit = now;
        var node = origin, route = [];
        for (var i = 0; i < 3 && node.par && node.par.g >= 1; i++) {
            route.unshift(node.par);
            node = node.par.a;
        }
        if (route.length) impulses.push(routeImpulse(route[0], route[0].a, route.slice(1)));
    }
    /* Per frame, not per millisecond: a faster screen forgets the movement sooner. */
    function decayPointerVelocity() {
        pointerVel.x *= .92;
        pointerVel.y *= .92;
    }
    function updateInsistence(now, dt) {
        heatDecay(dt, now);
        if (pointer && now > nextHeat) {
            nextHeat = now + 150;
            checkHeat();
        }
    }
    /* Axons grow toward their target; once there, their collaterals and myelin
       grow, and then the whole axon is baked. */
    function advanceAxons(dt, growthRate) {
        /* forEach on purpose: the axons inhLink() adds here wait for the next frame */
        axons.forEach(function (e) {
            if (e.g < 1) {
                e.g = Math.min(1, e.g + dt * AXON_GROWTH * growthRate * (e.quick ? 2.6 : 1) / e.len);
                if (e.g >= 1) {
                    e.b.arrived = true;
                    e.b.h = 1;
                    /* an interneuron just recruited sends its inhibitory axon back, once */
                    if (e.b.inh && !e.b.fb && !e.inh) {
                        e.b.fb = true;
                        inhLink(e.b, e.a);
                    }
                    /* the arrival itself fires an impulse; the empty route makes it a routed one */
                    impulses.push(routeImpulse(e, e.a, []));
                }
            } else if (!e.baked) {
                e.cg = Math.min(1, e.cg + dt / 2000);
                if (e.cg >= 1) {
                    drawEdge(sharpLayer, e, 1);
                    e.baked = true;
                }
            }
        });
    }
    /* Bodies fade in, dendrites grow, and a finished neuron is baked. */
    function advanceNeurons(dt, growthRate) {
        neurons.forEach(function (n) {
            if (n.done) n.sa = Math.min(1, n.sa + dt / SOMA_FADE_MS);
            if (n.arrived && n.done && n.g < 1) n.g = Math.min(1, n.g + dt * growthRate / DENDRITE_GROWTH_MS);
            if (!n.baked && n !== nucleus && n.g >= 1 && n.sa >= 1) bake(n);
        });
    }

    /* ---------- Main loop: draw steps ---------- */

    /* Red blood cells: moving dark gaps cut into every vessel of the deep
       plane, each vessel at its own pace (see updateBloodFlow). */
    function drawBloodCells() {
        if (!vessels.length) return;
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.setLineDash([4, 13]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,.5)';
        vessels.forEach(function (v) {
            if (v.g <= 0) return;
            /* a negative offset moves the gaps from a to b, the way the blood runs */
            ctx.lineDashOffset = -v.off;
            strokeRange(ctx, v.pts, vesselRange(v, v.g));
        });
        ctx.restore();
    }
    /* The pieces of cut capillaries, blurred like the deep plane they
       belong to. No blood runs in them any more. */
    function drawVesselGhosts(now) {
        vesselGhosts = vesselGhosts.filter(function (g) { return now - g.t0 < VESSEL_FADE_MS; });
        if (!vesselGhosts.length) return;
        farLive(DEPTH_VESSEL, function (c) {
            vesselGhosts.forEach(function (g) { drawVesselGhost(c, g, now); });
        });
    }
    /* A piece of a cut capillary: its body as drawVessel draws it, its cut
       end pinching shut, the whole fading out. Flat ends (butt) so the
       strokes of the taper never overlap and darken. */
    function drawVesselGhost(c, g, now) {
        var age = now - g.t0, p = easeOut(age / PINCH_MS);
        c.save();
        c.globalAlpha *= 1 - smoothstep(age / VESSEL_FADE_MS);
        c.lineCap = 'butt';
        VESSEL_STROKES.forEach(function (s) {
            c.strokeStyle = 'rgba(' + s[1] + ',' + s[2] + ')';
            c.lineWidth = s[0];
            if (g.body.length > 1) strokePath(c, g.body);
            drawPinch(c, g, s[0], p);
        });
        c.restore();
    }
    /* The cut end of a capillary at pinch p (0..1): at 0 it keeps its width
       up to the cut; at 1 it narrows to a point PINCH_RECEDE_PX short of it. */
    function drawPinch(c, g, width, p) {
        var Q = g.pinch, shown = Math.max(g.reach / 2, g.reach - p * PINCH_RECEDE_PX), s0 = 0;
        for (var j = 0; j < Q.length - 1 && s0 < shown; j++) {
            var d = dist(Q[j], Q[j + 1]), s1 = Math.min(s0 + d, shown);
            if (d > 0) {
                var end = lerpPoint(Q[j], Q[j + 1], (s1 - s0) / d);
                /* s0 < shown: shown is above 0 here */
                c.lineWidth = width * (1 - p * (s0 + s1) / 2 / shown);
                c.beginPath();
                c.moveTo(Q[j].x, Q[j].y);
                c.lineTo(end.x, end.y);
                c.stroke();
            }
            s0 += d;
        }
    }
    /* Where a capillary was cut: a soft dark blot (the plasma erased, as
       the blood cells are), growing a little as it fades. */
    function drawBlots(now) {
        blots = blots.filter(function (o) { return now - o.t0 < BLOT_MS; });
        if (!blots.length) return;
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        blots.forEach(function (o) {
            var u = (now - o.t0) / BLOT_MS;
            glow(ctx, o.x, o.y, BLOT_R0 + (BLOT_R1 - BLOT_R0) * easeOut(u), '0,0,0', .55 * (1 - smoothstep(u)));
        });
        ctx.restore();
    }
    /* The deep plane: what is baked, the vessels and astrocytes still
       appearing, the pieces of cut vessels, then the blood cells over all
       the vessels, and the blots of the cuts. */
    function drawDeepPlane(now) {
        ctx.clearRect(0, 0, W, H);
        blit(deepLayer);
        var growingVessels = vessels.filter(function (v) { return !v.baked && v.g > 0; });
        if (growingVessels.length) {
            farLive(DEPTH_VESSEL, function (c) { growingVessels.forEach(function (v) { drawVessel(c, v, v.g); }); });
        }
        var appearing = astrocytes.filter(function (g) { return !g.baked; });
        if (appearing.length) {
            farLive(DEPTH_GLIA, function (c) { appearing.forEach(function (g) { drawGlia(c, g, smoothstep(g.g)); }); });
        }
        drawVesselGhosts(now);
        drawBloodCells();
        drawBlots(now);
    }
    /* The network: what is baked (less the fibres the blade holds, see
       blitSharp), then everything still growing. Growing far neurons are
       drawn here, over the sharp axons, one depth at a time. */
    function drawNetwork(T) {
        blitSharp();
        axons.forEach(function (e) {
            if (e.baked) return;
            if (e.g >= 1) drawEdge(ctx, e, e.cg);
            else drawGrowingAxon(ctx, e);
        });
        [1, 2].forEach(function (z) {
            var live = neurons.filter(function (n) { return !n.baked && n.far && (n.z || 1) === z; });
            if (!live.length) return;
            farLive(DEPTH_NEURON[z], function (c) { live.forEach(function (n) { drawNeuron(c, n, T); }); });
        });
        neurons.forEach(function (n) { if (!n.baked && !n.far) drawNeuron(ctx, n, T); });
    }
    /* What the blade destroyed, fading out (see addGhost): a dead cell as
       it was, or pieces of fibre, solid to the end, still thrown for a
       moment when they just tore. */
    function drawGhost(c, g, now, T) {
        if (g.n) {
            drawNeuron(c, g.n, T);
            return;
        }
        c.globalAlpha *= g.look.a;
        g.parts.forEach(function (q) {
            var P = sweptPath(q.pts, q.from, g.t0, now);
            strokeTapered(c, P, P.length - 1, g.look.col, g.look.k);
        });
        if (g.bulb) drawBouton(c, g.bulb, RETRACTION_BULB_R, 1);
    }
    /* A fibre caught by the blade, bent toward it. Its baked copy is hidden
       only where it bends (stale): only that stretch is drawn then. */
    function drawSnag(c, s) {
        var i0 = s.stale ? s.from : 0, i1 = s.stale ? s.to : s.pts.length - 1, P = [], sp = [];
        for (var j = i0; j <= i1; j++) P.push(bentPoint(s, j));
        s.sp.forEach(function (q) {
            if (q.i >= i0 && q.i <= i1) sp.push({ i: q.i - i0, a: q.a, l: q.l });
        });
        c.save();
        c.globalAlpha *= s.look.a;
        strokeTapered(c, P, P.length - 1, s.look.col, s.look.k);
        drawSpines(c, { pts: P, sp: sp }, P.length - 1);
        if (s.tipR && i1 === s.pts.length - 1) drawBouton(c, P[P.length - 1], s.tipR, 1);
        c.restore();
    }
    /* A torn half of an axon (see addStump), thrown for a moment after it
       tore, with the side branches it carries, its tip a growth cone. */
    function drawStump(c, s, now) {
        var P = sweptPath(s.pts, s.from, s.t0, now), twig = twigLook();
        strokeTapered(c, P, P.length - 1, s.look.col, s.look.k);
        s.twigs.forEach(function (q) {
            var Q = sweptPath(q.pts, q.from, s.t0, now);
            strokeTapered(c, Q, Q.length - 1, twig.col, twig.k);
            if (q.tip) drawBouton(c, Q[Q.length - 1], q.tip, 1);
        });
        drawBouton(c, P[P.length - 1], RETRACTION_BULB_R, 1);
    }
    /* A torn dendrite growing back from its tip, which carries its growth
       cone, waiting or growing. While the dendrite is still thrown (or
       caught again), the lesion draws it, cone included. */
    function drawSprout(c, s, now) {
        if (s.t.snag) return;
        var upto = s.t0 ? (s.path.length - 1) * smoothstep((now - s.t0) / SPROUT_MS) : 0;
        strokeTapered(c, s.path, upto, s.look.col, s.look.k);
        drawBouton(c, s.path[Math.floor(upto)], RETRACTION_BULB_R, 1);
    }
    /* A torn branch on its way to where it stays (see addSweep). */
    function drawSweep(c, w, now) {
        var P = sweptPath(w.pts, w.from, w.t0, now), upto = Math.min(w.upto, P.length - 1);
        var tipR = w.tipR || (w.done ? 0 : w.cone);
        c.save();
        c.globalAlpha *= w.look.a;
        strokeTapered(c, P, upto, w.look.col, w.look.k);
        drawSpines(c, { pts: P, sp: w.sp }, upto);
        if (tipR && upto === P.length - 1) drawBouton(c, P[upto], tipR, 1);
        c.restore();
    }
    /* Everything the lesion draws live in the sharp plane, over the network. */
    function drawLesionGhosts(now, T) {
        ghosts = ghosts.filter(function (g) { return now - g.t0 < g.fade; });
        ghosts.forEach(function (g) {
            ctx.save();
            ctx.globalAlpha = 1 - smoothstep((now - g.t0) / g.fade);
            drawGhost(ctx, g, now, T);
            ctx.restore();
        });
        stumps.forEach(function (s) { drawStump(ctx, s, now); });
        sprouts.forEach(function (s) { drawSprout(ctx, s, now); });
        sweeps.forEach(function (w) { drawSweep(ctx, w, now); });
        snags.forEach(function (s) { drawSnag(ctx, s); });
    }

    /* The steps below run while the canvas adds light ('lighter', see frame).
       Three of them (spreadEchoes, releaseDelayedImpulses, advanceImpulses)
       move the simulation too: they stay here because their place among the
       draw steps decides what a frame shows. */

    function echoReach() {
        return Math.min(520, Math.max(W, H) * .45);
    }
    /* Echo (nothing drawn itself): an invisible front spreads from the click,
       and each neuron it reaches fires fast impulses away from the click. */
    function spreadEchoes(now) {
        var reach = echoReach();
        echoes = echoes.filter(function (c) { return now - c.t0 < ECHO_MS; });
        echoes.forEach(function (c) {
            var r0 = c.r;
            c.r = (1 - Math.pow(1 - Math.min(1, (now - c.t0) / ECHO_MS), 2.2)) * reach;
            neurons.forEach(function (n) {
                var d = dist(n, c);
                if (d < r0 || d >= c.r || !n.arrived || n.sa < 1 || now < n.q) return;
                n.h = 1;
                var dir = d > 1 ? { x: (n.x - c.x) / d, y: (n.y - c.y) / d } : null;
                var e = nextAxon(n, dir);
                if (e) {
                    impulses.push(hopImpulse(e, n, HOPS_DIRECTED, dir, 1));
                    n.cd = now + 300;
                }
            });
        });
    }
    /* Insisted strokes glow a little more with each pass, so the user sees
       the passes being recorded before the connection appears. */
    function drawInsistenceGlow() {
        for (var k in heatCells) {
            var cell = heatCells[k];
            if (cell.v < 1.6 || cell.n < .5) continue;
            var alpha = .16 * Math.min(1, (cell.v - 1) / Math.max(1, cell.need - 1));
            glow(ctx, cell.sx / cell.n, cell.sy / cell.n, 16, '160,228,255', alpha);
        }
    }
    function drawPointerTrail(now) {
        pointerTrail = pointerTrail.filter(function (g) { return now - g.t < TRAIL_MS; });
        for (var i = 1; i < pointerTrail.length; i++) {
            var a = pointerTrail[i - 1], b = pointerTrail[i];
            /* a gap in time is a gap in the trail: the pointer left and came back */
            if (b.t - a.t > 120) continue;
            var k = Math.pow(1 - (now - b.t) / TRAIL_MS, 1.6);
            ctx.lineWidth = .6 + 1.2 * k;
            ctx.strokeStyle = 'rgba(180,232,255,' + (.3 * k) + ')';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
        }
    }
    /* The scalpel's gleam: a crisp near-white line over a faint glow, along
       the blade's last GLEAM_MS, each segment as thin and faint as its older
       end is old, so it tapers to nothing there; and a glint at the tip
       while the button is held. A new cut never joins the previous one. */
    function drawBladeGleam(now) {
        cutTrail = cutTrail.filter(function (g) { return now - g.t < GLEAM_MS; });
        strokeGleam(now, GLEAM_GLOW_W, .16);
        strokeGleam(now, GLEAM_CORE_W, .85);
        if (!cutting || !bladeAt) return;
        glow(ctx, bladeAt.x, bladeAt.y, GLINT_R, COL_GLEAM, .7);
        glow(ctx, bladeAt.x, bladeAt.y, GLINT_CORE_R, '255,255,255', .9);
    }
    function strokeGleam(now, width, alpha) {
        for (var i = 1; i < cutTrail.length; i++) {
            var a = cutTrail[i - 1], b = cutTrail[i], k = 1 - (now - a.t) / GLEAM_MS;
            if (b.start || k <= 0) continue;
            ctx.lineWidth = width * k;
            ctx.strokeStyle = 'rgba(' + COL_GLEAM + ',' + (alpha * k) + ')';
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
        }
    }
    /* A spark where a fibre tore or a capillary was cut: the only flash
       of the lesion, a blue-white point gone within SPARK_MS. */
    function drawSparks(now) {
        sparks = sparks.filter(function (s) { return now - s.t0 < SPARK_MS; });
        sparks.forEach(function (s) {
            var k = 1 - (now - s.t0) / SPARK_MS;
            glow(ctx, s.x, s.y, SPARK_R, COL_GLEAM, k);
            glow(ctx, s.x, s.y, GLINT_CORE_R, '255,255,255', k);
        });
    }
    /* An axon lights up while an impulse runs on it. The fade is per frame. */
    function drawAxonFlashes() {
        axons.forEach(function (e) {
            if (e.h <= FLASH_MIN || e.snag) return;
            ctx.lineWidth = 1.6;
            ctx.strokeStyle = 'rgba(' + COL_IMPULSE + ',' + (.55 * e.h) + ')';
            strokePath(ctx, e.pts);
            e.h *= .95;
        });
    }
    /* Impulses that have waited out their synaptic delay go on. They join the
       list before advanceImpulses runs, so they move in this very frame. */
    function releaseDelayedImpulses(now) {
        delayedImpulses = delayedImpulses.filter(function (p) {
            if (now < p.at) return true;
            if (p.to.q > now) return false;   /* inhibited while waiting: it stays silent */
            relay(p.s, p.to, impulses);
            return false;
        });
    }
    function advanceImpulses(now, dt) {
        var keep = [];
        impulses.forEach(function (s) {
            var last = s.e.pts.length - 1, forward = s.from === s.e.a;
            s.t += dt * impulseSpeed(s) / s.e.len;
            var t = Math.min(s.t, 1);
            drawAxonImpulse(ctx, s.e, (forward ? t : 1 - t) * last, forward ? -1 : 1, 1);
            s.e.h = Math.max(s.e.h, .9);
            if (s.t < 1) keep.push(s);
            else arriveImpulse(s, forward, now, keep);
        });
        impulses = keep.slice(-MAX_IMPULSES);
    }
    /* A neuron that fires: a glow, and its dendrites light up. The fade is per frame. */
    function drawNeuronFlashes() {
        neurons.forEach(function (n) {
            if (n.h <= FLASH_MIN) return;
            var k = n.far ? .5 : 1;
            glow(ctx, n.x, n.y, n.r * 5, '150,225,255', .6 * n.h * k);
            if (n.g >= 1) {
                ctx.lineWidth = 1;
                ctx.strokeStyle = 'rgba(' + COL_BOUTON + ',' + (.4 * n.h * k) + ')';
                n.td.forEach(function (t) { if (!t.snag) strokePath(ctx, t.pts); });
            }
            n.h *= .955;
        });
    }
    /* Synapses at work: the bouton swells and flashes as it releases, then
       the current it caused runs down the receiving dendrite to the cell
       body. Fixed size, it only fades. */
    function drawSynapseActivity(now) {
        synapseFlashes = synapseFlashes.filter(function (q) { return now - q.t0 < SYN_MS; });
        synapseFlashes.forEach(function (q) {
            var u = (now - q.t0) / SYN_MS, P = q.e.pts;
            if (q.e.bk) {
                /* an inhibitory axon: its whole basket releases */
                var fade = 1 - u / .6;
                if (u < .6) q.e.bk.forEach(function (p) { drawBouton(ctx, p, 1.1 * (1 + 1.4 * fade), fade); });
                return;
            }
            if (u < .5) drawBouton(ctx, P[P.length - 1], 1.5 * (1 + 1.3 * (1 - u * 2)), 1 - u * 2);
            if (u > .25) drawImpulse(ctx, q.e.den.pts, q.e.den.si * (1 - (u - .25) / .75), 1, .6);
        });
    }

    /* ---------- Main loop: frame ---------- */

    function frame(now) {
        if (document.hidden) { running = false; return; }
        if (W < 1 || H < 1 || !sharpLayer.canvas.width) { requestAnimationFrame(tick); return; }
        var dt = Math.min(50, now - (prevFrameAt || now));
        prevFrameAt = now;
        var T = now / 1000;
        /* Taken once: the steps below add neurons, yet the whole frame decides
           on what was true when it started. */
        var full = doneCount() >= neuronBudget;
        var boost = now < boostUntil;
        var growthRate = boost ? BOOST_GROWTH : 1;

        updateFps(dt);
        growTissue(now, dt);
        updateBloodFlow(now, dt);
        updateResting(now, dt);
        seedAlongPointer(now, full);
        growOnItsOwn(now, full, boost);
        updateLesion(now);
        emitTowardOrigin(now);
        decayPointerVelocity();
        updateInsistence(now, dt);
        advanceAxons(dt, growthRate);
        advanceNeurons(dt, growthRate);

        drawDeepPlane(now);
        drawNetwork(T);
        drawLesionGhosts(now, T);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        spreadEchoes(now);
        drawInsistenceGlow();
        drawPointerTrail(now);
        drawBladeGleam(now);
        drawSparks(now);
        drawAxonFlashes();
        releaseDelayedImpulses(now);
        advanceImpulses(now, dt);
        drawNeuronFlashes();
        drawSynapseActivity(now);
        ctx.restore();

        requestAnimationFrame(tick);
    }
    /* The loop pauses while the tab is hidden and starts again when it shows. */
    function start() {
        if (running || document.hidden) return;
        running = true;
        prevFrameAt = 0;
        requestAnimationFrame(tick);
    }

    /* ---------- Error boundary ---------- */

    /* The only try/catch of the file. Everything the browser calls into the
       animation (frames, pointer events, timers) goes through guarded(): if
       one of them throws, the animation stops for good and the canvas is
       hidden, instead of leaving a frozen picture that still swallows the
       pointer. */
    function halt(err) {
        halted = true;
        clearInterval(spontaneousTimer);
        canvasEl.style.display = 'none';
        if (window.console) window.console.error('neural-network.js: animation stopped', err);
    }
    function guarded(fn) {
        return function () {
            if (halted) return undefined;
            try {
                return fn.apply(this, arguments);
            } catch (err) {
                halt(err);
                return undefined;
            }
        };
    }
    var tick = guarded(frame);

    /* ---------- Public hook ---------- */

    /* window.NeuralNetwork: a read-only window on the running network, for
       tests and for the curious. stats() returns plain numbers; nothing in
       it can change the network. */
    function countWhere(list, test) {
        return list.filter(test).length;
    }
    function stats() {
        return {
            neurons: neurons.length,
            budget: neuronBudget,
            inhibitory: countWhere(neurons, function (n) { return n.inh; }),
            synapses: axons.length,
            myelinated: countWhere(axons, function (e) { return !!e.my; }),
            capillaries: countWhere(vessels, function (v) { return v.g > 0; }),
            astrocytes: astrocytes.length,
            impulses: impulses.length,
            fps: Math.round(fps)
        };
    }
    function publishHook() {
        window.NeuralNetwork = Object.freeze({ stats: stats, version: VERSION });
    }

    /* ---------- Start ---------- */

    canvasEl.addEventListener('pointermove', guarded(onMove));
    canvasEl.addEventListener('pointerdown', guarded(onDown));
    canvasEl.addEventListener('pointerleave', guarded(onLeave));
    canvasEl.addEventListener('pointerup', guarded(onUp));
    canvasEl.addEventListener('pointercancel', guarded(onLeave));
    canvasEl.addEventListener('mousedown', guarded(preventMiddleDefault));
    canvasEl.addEventListener('auxclick', guarded(preventMiddleDefault));

    spontaneousTimer = setInterval(guarded(fireSpontaneous), SPONTANEOUS_MS);

    window.addEventListener('resize', onResize);
    resize();
    publishHook();

    document.addEventListener('visibilitychange', start);
    start();
})();
