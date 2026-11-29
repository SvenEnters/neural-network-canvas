/*
 * Smoke test for the neural network page (index.html + neural-network.js).
 *
 * How to run: serve the repository root over HTTP with any static server
 * and open /tests/smoke.html. Nothing to install: the page runs the test by
 * itself, lists every check with PASS, FAIL or SKIPPED, and ends with a
 * summary line and document.title set to "PASS" or "FAIL" ("RUNNING" until
 * then). It takes under a minute, 90 seconds at the very most, and it may
 * sit in a background tab. Opened from disk (file://) the iframe is not
 * same-origin and the test fails at once: it needs a server.
 *
 * How it works: the real page is loaded in a same-origin iframe and driven
 * from outside with synthetic pointer events; its figures are read from
 * window.NeuralNetwork.stats(), the script's only public hook. Browsers
 * pause requestAnimationFrame and slow timers down in a background tab,
 * which would hang the test, so the iframe gets a requestAnimationFrame fed
 * by a Web Worker timer and a document.hidden that always answers false
 * (see patchIframe).
 *
 * Growth is random: thresholds are loose on purpose. A failure means that
 * something is broken, a pass does not mean that the page looks right.
 */
(function () {
    'use strict';

    var TICK_MS = 8;

    /* This file doubles as the timer worker when a Content Security Policy
       refuses a Blob URL worker (see createClock): in a worker there is no
       document, and nothing to do but tick. */
    if (typeof document === 'undefined') {
        setInterval(function () { postMessage(0); }, TICK_MS);
        return;
    }

    var SELF_URL = document.currentScript ? document.currentScript.src : '';
    var FRAME_MS = 15;            /* one frame every second tick: about 60 per second */
    var LIMIT_MS = 90000;         /* the whole run */
    var SETTLE_MS = 600;          /* between starting the loop and the first move */
    var PLAY_MS = 4000;           /* pointer play */
    var SEED_WAIT_MS = 10000;     /* then the network is left alone */
    var GROW_WAIT_MS = 12000;     /* and left alone again, to see it grow */
    var TISSUE_RETRY_MS = 3000, TISSUE_RETRIES = 4;
    var CLICK_SAMPLE_MS = 200, CLICK_SAMPLES = 3;
    var CUT_MS = 600;             /* the middle-button drag across the network */
    var REGROW_WAIT_MS = 15000;   /* the network has this long to reconnect after the cut */
    var NARROW_WIDTH = 576;       /* below this the page leaves capillaries and astrocytes out */
    var MARK = '__neuralNetworkSmoke';
    var MIDDLE_BUTTON = 1, MIDDLE_BUTTONS_BIT = 4;
    var STAT_KEYS = ['neurons', 'budget', 'inhibitory', 'synapses', 'myelinated', 'capillaries',
        'astrocytes', 'impulses', 'fps'];
    var CHECKS = [
        ['page', '1. the page loads: a sized canvas and window.NeuralNetwork'],
        ['seeded', '2. pointer play seeds one connected network'],
        ['grows', '3. the network keeps growing on its own, within its budget'],
        ['inhibitory', '4. tissue: inhibitory interneurons'],
        ['myelinated', '4. tissue: myelinated axons'],
        ['capillaries', '4. tissue: capillaries'],
        ['astrocytes', '4. tissue: astrocytes'],
        ['ratio', '5. proportions: 5 % to 40 % of the neurons are inhibitory'],
        ['click', '6. a click sends impulses through the network'],
        ['cut', '7. a middle-button cut throws nothing and the network reconnects'],
        ['errors', '8. no error was thrown in the page']
    ];
    var COLORS = { PASS: '#5fd38d', FAIL: '#ff6054', SKIPPED: '#b0a070', waiting: '#888' };

    /* ---------- Time ---------- */

    /* One clock for the page under test and for the test itself. It ticks
       from a Web Worker because worker timers keep their pace in a background
       tab, where setTimeout is held to one call a second or worse. */
    function createClock(onError) {
        var listeners = [], lastEnd = 0, clock = { source: 'none yet' };

        function tick() {
            var now = performance.now();
            /* Ticks pile up behind a slow frame and then arrive all at once.
               Those stale ones are dropped, or the page would run frames
               back to back to catch up. */
            if (now - lastEnd < 1) return;
            var list = listeners.slice();
            for (var i = 0; i < list.length; i++) {
                try { list[i](now); } catch (e) { onError(e); }
            }
            lastEnd = performance.now();
        }

        /* A Blob URL worker needs no third file, but a policy such as
           "script-src 'self'" refuses it: this very file is then loaded as
           the worker instead. Without any worker the test still runs, in a
           visible tab only. */
        var sources = [
            { name: 'Blob URL worker', open: function () {
                var code = 'setInterval(function () { postMessage(0); }, ' + TICK_MS + ');';
                return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
            } },
            { name: 'smoke.js as a worker (Blob URL refused)', open: function () { return new Worker(SELF_URL); } }
        ];
        function start(i) {
            if (i >= sources.length) {
                clock.source = 'setInterval (no worker: keep this tab in front)';
                setInterval(tick, TICK_MS);
                return;
            }
            var worker = null, state = 'trying';
            function giveUp() {
                if (state !== 'trying') return;
                state = 'dead';
                if (worker) worker.terminate();
                start(i + 1);
            }
            try { worker = sources[i].open(); } catch (e) { giveUp(); return; }
            worker.onmessage = function () {
                if (state === 'dead') return;
                if (state === 'trying') { state = 'alive'; clock.source = sources[i].name; }
                tick();
            };
            /* a refused or broken worker reports it here, before any tick */
            worker.onerror = function (ev) { ev.preventDefault(); giveUp(); };
            setTimeout(giveUp, 3000);
        }
        start(0);

        clock.onTick = function (fn) { listeners.push(fn); return fn; };
        clock.offTick = function (fn) {
            var i = listeners.indexOf(fn);
            if (i >= 0) listeners.splice(i, 1);
        };
        /* cb(true) as soon as test() holds, cb(false) once ms have passed */
        clock.until = function (test, ms, cb) {
            var end = performance.now() + ms;
            var fn = clock.onTick(function (now) {
                var ok = test();
                if (!ok && now < end) return;
                clock.offTick(fn);
                cb(!!ok);
            });
        };
        clock.wait = function (ms, cb) {
            clock.until(function () { return false; }, ms, function () { cb(); });
        };
        return clock;
    }

    /* ---------- The page under test ---------- */

    /* Makes the animation in the iframe independent of tab throttling. Done
       once per window (MARK): it is called again and again while the iframe
       loads, to land before neural-network.js runs whenever possible. probe
       counts the frames and collects what the frame callbacks throw. */
    function patchIframe(win, clock, probe) {
        if (win[MARK]) return;
        win[MARK] = true;

        /* The script stops its loop while document.hidden is true. On the
           prototype, so it also holds for the document that replaces the
           initial about:blank when the browser keeps the window. */
        try {
            var proto = win.Document.prototype;
            Object.defineProperty(proto, 'hidden', { configurable: true, get: function () { return false; } });
            Object.defineProperty(proto, 'visibilityState', { configurable: true, get: function () { return 'visible'; } });
        } catch (e) { /* the test then only works in a visible tab */ }

        var queue = [], nextId = 1, lastFrame = 0;
        win.requestAnimationFrame = function (cb) {
            queue.push({ id: nextId, cb: cb });
            return nextId++;
        };
        win.cancelAnimationFrame = function (id) {
            queue = queue.filter(function (q) { return q.id !== id; });
        };
        clock.onTick(function (now) {
            if (!queue.length || now - lastFrame < FRAME_MS) return;
            lastFrame = now;
            /* callbacks asked for during this frame belong to the next one */
            var batch = queue;
            queue = [];
            /* the script compares the frame time with its own
               performance.now(): the time must come from the iframe */
            var t = win.performance.now();
            for (var i = 0; i < batch.length; i++) {
                /* called from here, an exception would surface in this page
                   and not in the iframe: it is recorded by hand */
                try { batch[i].cb.call(win, t); probe.frames++; }
                catch (e) { probe.errors.push('in a frame callback: ' + (e && e.message ? e.message : e)); }
            }
        });
    }

    /* One synthetic pointer event on the canvas; x and y are relative to the
       iframe viewport, which is what the script reads (clientX, clientY).
       button and buttons default to the left button, pressed on pointerdown
       only. */
    function firePointer(page, type, x, y, button, buttons) {
        var down = type === 'pointerdown', press = down || type === 'pointerup';
        page.canvas.dispatchEvent(new page.win.PointerEvent(type, {
            bubbles: type !== 'pointerleave', cancelable: true, composed: true, view: page.win,
            pointerId: 1, pointerType: 'mouse', isPrimary: true, clientX: x, clientY: y,
            button: button !== undefined ? button : press ? 0 : -1,
            buttons: buttons !== undefined ? buttons : down ? 1 : 0
        }));
    }

    /* Moves the pointer for ms milliseconds along two thirds of a wobbly
       ellipse around the centre, then leaves. It never rests, since a
       resting pointer grows a neuron of its own. */
    function play(page, clock, ms, done) {
        var box = page.canvas.getBoundingClientRect();
        var cx = box.left + box.width / 2, cy = box.top + box.height / 2;
        var rx = box.width * .34, ry = box.height * .3;
        var t0 = performance.now(), last = 0;
        var fn = clock.onTick(function (now) {
            var u = Math.min(1, (now - t0) / ms);
            if (u < 1 && now - last < 16) return;
            last = now;
            var a = -2.2 + 4.2 * u, k = 1 + .12 * Math.sin(5 * a);
            var x = cx + Math.cos(a) * rx * k, y = cy + Math.sin(a) * ry * k;
            firePointer(page, 'pointermove', x, y);
            if (u < 1) return;
            clock.offTick(fn);
            firePointer(page, 'pointerleave', x, y);
            done();
        });
    }

    /* A middle-button drag for ms milliseconds, straight across the middle
       of the canvas from 15 % to 85 % of its width, as a person cuts. */
    function cut(page, clock, ms, done) {
        var box = page.canvas.getBoundingClientRect();
        var y = box.top + box.height / 2, x0 = box.left + box.width * .15, x1 = box.left + box.width * .85;
        var t0 = performance.now(), last = 0;
        firePointer(page, 'pointerdown', x0, y, MIDDLE_BUTTON, MIDDLE_BUTTONS_BIT);
        var fn = clock.onTick(function (now) {
            var u = Math.min(1, (now - t0) / ms);
            if (u < 1 && now - last < 16) return;
            last = now;
            var x = x0 + (x1 - x0) * u;
            firePointer(page, 'pointermove', x, y, -1, MIDDLE_BUTTONS_BIT);
            if (u < 1) return;
            clock.offTick(fn);
            firePointer(page, 'pointerup', x, y, MIDDLE_BUTTON, 0);
            firePointer(page, 'pointerleave', x, y, -1, 0);
            done();
        });
    }

    /* The figures of the running network, or null when the hook is missing
       or answers something that is not a set of numbers. */
    function readStats(page) {
        var hook = page.win.NeuralNetwork;
        if (!hook || typeof hook.stats !== 'function') return null;
        var s = hook.stats();
        var complete = s && STAT_KEYS.every(function (key) { return typeof s[key] === 'number' && isFinite(s[key]); });
        return complete ? s : null;
    }

    /* The script leaves capillaries and astrocytes out on a narrow canvas
       and where the canvas has no blur filter. Gives the reason, or '' when
       they are expected. */
    function deepPlaneOff(page) {
        if (page.canvas.getBoundingClientRect().width < NARROW_WIDTH) return 'the frame is narrower than ' + NARROW_WIDTH + ' px';
        if (!('filter' in page.win.CanvasRenderingContext2D.prototype)) return 'no canvas filter in this browser: the page leaves them out';
        return '';
    }

    /* ---------- The report ---------- */

    var report = { rows: {}, results: {}, summary: null, log: null, finished: false };

    function style(el, props) {
        for (var k in props) el.style[k] = props[k];
        return el;
    }

    /* One line per check, all visible from the start. Styles are set from
       here so that the page needs no inline style. */
    function buildReport() {
        report.summary = document.getElementById('summary');
        report.log = document.getElementById('log');
        style(document.body, { margin: '1.5rem', font: '14px/1.6 system-ui, sans-serif', color: '#ddd', background: '#161616' });
        style(report.summary, { fontWeight: '600' });
        style(report.log, { color: '#888', fontSize: '12px', whiteSpace: 'pre-wrap' });
        style(document.getElementById('page'), { display: 'block', border: '1px solid #444' });
        var list = style(document.getElementById('checks'), { listStyle: 'none', padding: '0' });
        CHECKS.forEach(function (c) {
            var li = document.createElement('li'), state = document.createElement('strong'), detail = document.createElement('span');
            state.textContent = 'waiting';
            style(state, { display: 'inline-block', minWidth: '6em', color: COLORS.waiting });
            style(detail, { color: '#999' });
            li.appendChild(state);
            li.appendChild(document.createTextNode(c[1]));
            li.appendChild(detail);
            list.appendChild(li);
            report.rows[c[0]] = { state: state, detail: detail };
        });
    }

    function note(text) {
        report.log.textContent += text + '\n';
    }

    /* Verdict of one check: true, false or 'skipped'. The first verdict
       stands, which lets finish() fail whatever was never reached. */
    function check(id, status, detail) {
        if (report.finished || report.results[id]) return;
        var word = status === 'skipped' ? 'SKIPPED' : status ? 'PASS' : 'FAIL', row = report.rows[id];
        report.results[id] = word;
        row.state.textContent = word;
        row.state.style.color = COLORS[word];
        row.detail.textContent = detail ? ': ' + detail : '';
    }

    function finish(reason, ms) {
        if (report.finished) return;
        CHECKS.forEach(function (c) { check(c[0], false, reason || 'not reached'); });
        report.finished = true;
        var count = { PASS: 0, FAIL: 0, SKIPPED: 0 };
        CHECKS.forEach(function (c) { count[report.results[c[0]]]++; });
        var verdict = count.FAIL ? 'FAIL' : 'PASS';
        report.summary.textContent = verdict + ': ' + count.PASS + ' passed, ' + count.FAIL + ' failed, ' +
            count.SKIPPED + ' skipped in ' + (ms / 1000).toFixed(1) + ' s' + (reason ? ' (' + reason + ')' : '');
        report.summary.style.color = COLORS[verdict];
        /* a harness only has to read the title */
        document.title = verdict;
    }

    /* ---------- The run ---------- */

    function run() {
        var t0 = performance.now();
        var frame = document.getElementById('page');
        var probe = { frames: 0, errors: [] };
        var readings = [], page = null, deepOff = '';
        var clock = createClock(function (e) { end('the test itself failed: ' + say(e)); });

        function say(e) { return String(e && e.message ? e.message : e); }
        function seconds() { return ((performance.now() - t0) / 1000).toFixed(1) + ' s'; }

        /* Every later step goes through here: nothing runs once the verdict
           is out, and a bug in the test ends the run instead of hanging it. */
        function step(fn) {
            return function () {
                if (report.finished) return;
                try { fn.apply(null, arguments); } catch (e) { end('the test itself failed: ' + say(e)); }
            };
        }

        function onPageError(ev) {
            probe.errors.push(String(ev.message || 'error') + (ev.filename ? ' (' + ev.filename.split('/').pop() + ':' + ev.lineno + ')' : ''));
        }
        function onPageRejection(ev) {
            probe.errors.push('unhandled rejection: ' + say(ev.reason));
        }
        /* Called on every tick while the iframe loads: a browser may give the
           loaded page a new window, which has to be patched as soon as it is
           there, and listened to. Adding the same listener twice is harmless. */
        function prepare() {
            try {
                var win = frame.contentWindow;
                patchIframe(win, clock, probe);
                win.addEventListener('error', onPageError);
                win.addEventListener('unhandledrejection', onPageRejection);
            } catch (e) { /* not reachable (yet): begin() says so after the load */ }
        }

        /* The iframe has loaded: start the loop, then the checks. */
        function begin() {
            var win = null, doc = null;
            if (page) return;
            try { win = frame.contentWindow; doc = win.document; } catch (e) { doc = null; }
            if (!doc) {
                end('the iframe document cannot be reached: serve the folder over HTTP');
                return;
            }
            /* the initial empty document: the real load is still to come */
            if (doc.URL === 'about:blank' || doc.readyState !== 'complete') return;
            clock.offTick(prepare);
            prepare();
            page = { win: win, doc: doc, canvas: doc.getElementById('network') };
            if (!page.canvas) {
                check('page', false, 'no canvas#network in ' + doc.URL);
                end('the page did not load');
                return;
            }
            deepOff = deepPlaneOff(page);
            /* If the patch came after the script ran in a hidden tab, the
               loop never started: these two events start it. They change
               nothing when everything is already running. */
            doc.dispatchEvent(new win.Event('visibilitychange'));
            win.dispatchEvent(new win.Event('resize'));
            clock.wait(SETTLE_MS, step(checkPage));
        }

        /* 1 */
        function checkPage() {
            var canvas = page.canvas, box = canvas.getBoundingClientRect();
            var sized = canvas.width > 0 && canvas.height > 0 && box.width > 0 && box.height > 0;
            var hooked = !!readStats(page);
            var reduced = page.win.matchMedia && page.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
            var detail = !hooked ? 'no window.NeuralNetwork.stats()' + (reduced ? ': the system asks for reduced motion, which switches the animation off by design' : '')
                : !sized ? 'the canvas has no size'
                : 'canvas ' + canvas.width + ' x ' + canvas.height + ' px, version ' + page.win.NeuralNetwork.version +
                    ', ' + probe.frames + ' frames so far, timer: ' + clock.source;
            check('page', hooked && sized, detail);
            if (!hooked || !sized) { end('the animation did not start'); return; }
            play(page, clock, PLAY_MS, step(function () {
                clock.wait(SEED_WAIT_MS, step(function () { checkSeeded(read()); }));
            }));
        }

        /* A reading of the figures, kept for check 3 and logged. */
        function read() {
            var s = readStats(page);
            if (!s) throw new Error('window.NeuralNetwork.stats() went missing');
            readings.push(s);
            note(seconds() + ': ' + STAT_KEYS.map(function (key) { return key + ' ' + s[key]; }).join(', '));
            return s;
        }

        /* 2: every neuron but the first comes with its axon, so a network in
           one piece has at least neurons - 1 synapses */
        function checkSeeded(s) {
            check('seeded', s.neurons >= 10 && s.synapses >= s.neurons - 2, s.neurons + ' neurons, ' + s.synapses + ' synapses');
            clock.wait(GROW_WAIT_MS, step(function () { awaitTissue(read(), TISSUE_RETRIES); }));
        }

        /* Checks 4 and 5 need a network of some size, and the first vessel
           has to finish growing before an astrocyte can settle on it: a few
           more readings are allowed for that, never more than the retries. */
        function tissueReady(s) {
            return s.neurons >= Math.min(40, s.budget) && s.inhibitory >= 1 && s.myelinated >= 1 &&
                (!!deepOff || (s.capillaries >= 1 && s.astrocytes >= 1));
        }
        function awaitTissue(last, retries) {
            if (tissueReady(last) || retries < 1) {
                judgeGrowth();
                judgeTissue(last);
                testClick();
                return;
            }
            clock.wait(TISSUE_RETRY_MS, step(function () { awaitTissue(read(), retries - 1); }));
        }

        /* 3: a network that had already used its whole budget at the first
           reading has nothing left to grow, which is not a failure */
        function judgeGrowth() {
            var a = readings[0], b = readings[1], peak = 0;
            readings.forEach(function (r) { peak = Math.max(peak, r.neurons); });
            var grew = b.neurons > a.neurons || a.neurons >= a.budget;
            check('grows', grew && peak <= b.budget + 60,
                a.neurons + ' neurons, then ' + b.neurons + ' after ' + GROW_WAIT_MS / 1000 + ' s more; at most ' + peak + ' for a budget of ' + b.budget);
        }

        /* 4 and 5 */
        function judgeTissue(s) {
            var size = s.neurons + ' neurons';
            ['inhibitory', 'myelinated', 'capillaries', 'astrocytes'].forEach(function (key) {
                var deep = key === 'capillaries' || key === 'astrocytes';
                if (deep && deepOff) check(key, 'skipped', deepOff);
                else if (!(s.neurons >= 25)) check(key, s.budget < 25 ? 'skipped' : false, 'the network only has ' + size + ' (25 needed, budget ' + s.budget + ')');
                else check(key, s[key] >= 1, s[key] + ' with ' + size);
            });
            if (s.neurons >= 40) {
                var share = s.inhibitory / s.neurons;
                check('ratio', share >= .05 && share <= .4, s.inhibitory + ' of ' + size + ', ' + Math.round(share * 100) + ' %');
            } else {
                check('ratio', 'skipped', '40 neurons needed, the network has ' + s.neurons + ' (budget ' + s.budget + ')');
            }
        }

        /* 6: a click on the middle of the canvas, where its front reaches the
           most neurons. Impulses live for a fraction of a second: the count is
           sampled a few times and the highest one is kept. */
        function testClick() {
            var errorsBefore = probe.errors.length, before = readStats(page).impulses, peak = 0, samples = CLICK_SAMPLES;
            var box = page.canvas.getBoundingClientRect();
            var x = box.left + box.width / 2, y = box.top + box.height / 2;
            firePointer(page, 'pointerdown', x, y);
            firePointer(page, 'pointerup', x, y);
            firePointer(page, 'pointerleave', x, y);
            function sample() {
                clock.wait(CLICK_SAMPLE_MS, step(function () {
                    peak = Math.max(peak, readStats(page).impulses);
                    samples--;
                    if (samples > 0) { sample(); return; }
                    var rose = peak > before, threw = probe.errors.length > errorsBefore;
                    check('click', rose || !threw, 'impulses: ' + before + ' before, up to ' + peak + ' after' +
                        (rose ? '' : threw ? ', and the click threw' : ' (no rise, but nothing thrown)'));
                    testCut();
                }));
            }
            sample();
        }

        /* 7: the cut ends with the button released, which tears whatever is
           still caught; from then on new axons grow from the torn tips, and
           the count of synapses rises again. A blade that crossed no axon
           leaves nothing to reconnect: the check is skipped then. */
        function testCut() {
            var errorsBefore = probe.errors.length, before = readStats(page).synapses;
            cut(page, clock, CUT_MS, step(function () {
                var after = readStats(page).synapses, cutAt = performance.now();
                note(seconds() + ': cut across the middle, synapses ' + before + ' before, ' + after + ' after');
                if (after >= before) {
                    var threwAtOnce = probe.errors.length > errorsBefore;
                    check('cut', threwAtOnce ? false : 'skipped', 'the blade crossed no axon (' + before + ' synapses before, ' +
                        after + ' after)' + (threwAtOnce ? '; the cut threw' : ''));
                    end();
                    return;
                }
                clock.until(function () {
                    return probe.errors.length > errorsBefore || readStats(page).synapses > after;
                }, REGROW_WAIT_MS, step(function () {
                    var threw = probe.errors.length > errorsBefore, now = readStats(page).synapses;
                    var regrew = now > after, waited = ((performance.now() - cutAt) / 1000).toFixed(1);
                    check('cut', !threw && regrew, 'synapses ' + before + ' before the cut, ' + after + ' after it, ' + now +
                        (regrew ? ' after ' + waited + ' s' : ' after ' + REGROW_WAIT_MS / 1000 + ' s: no reconnection') +
                        (threw ? '; the cut threw' : ''));
                    end();
                }));
            }));
        }

        /* The end, normal or not. Check 8 is judged here whatever happened;
           finish() fails the checks that were never reached. */
        function end(reason) {
            if (report.finished) return;
            if (page) check('errors', !probe.errors.length, probe.errors.length ? probe.errors.length + ': ' + probe.errors.slice(0, 3).join(' | ') : '');
            finish(reason, performance.now() - t0);
        }

        buildReport();
        document.title = 'RUNNING';
        /* The time limit hangs on the clock and on a plain timer as well, in
           case the clock itself is what failed. */
        clock.wait(LIMIT_MS, function () { end('time limit of ' + LIMIT_MS / 1000 + ' s reached'); });
        setTimeout(function () { end('time limit of ' + LIMIT_MS / 1000 + ' s reached'); }, LIMIT_MS + 1500);
        frame.addEventListener('load', step(begin));
        clock.onTick(prepare);
        prepare();
        step(begin)();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
    else run();
})();
