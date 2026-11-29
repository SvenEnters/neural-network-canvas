# Neural network canvas

An interactive, scientifically inspired neural network that grows from your pointer, in one dependency-free JavaScript file.

Live demo: https://svenenters.github.io/neural-network-canvas/

## Try it

Open `index.html` in a browser. That is all: there is nothing to install and nothing to build.

You can also serve the folder with any static server, for example one of these (either works):

```sh
npx serve .
python -m http.server 8000
```

### Smoke test

`tests/smoke.html` loads the page in an iframe, plays with it through synthetic pointer events and reports a list of checks, a summary line and `PASS` or `FAIL` in the tab title, in under a minute. The iframe has to be same-origin, so the test needs a local server: start one of the commands above from the repository root and open `/tests/smoke.html` on it (for example `http://localhost:8000/tests/smoke.html`). Opened straight from disk it fails at once.

## What you can do

| Gesture | What happens |
| --- | --- |
| Move | A short glowing trail follows the pointer and seeds neurons along the way, each wired to its nearest neighbour. Impulses run in the direction you move. |
| Rest | A neuron hatches under the pointer, wired as it hatches, and swells while you stay; on an existing neuron, that neuron swells. |
| Click | An echo spreads from the click: the neurons it reaches fire away from it, and the network grows faster for a few seconds. |
| Retrace the same stroke | Each pass glows a little more, then an axon is forged along the average of your passes. |
| Middle-button drag | A scalpel: cell bodies it touches die, fibres are caught and torn, capillaries pinch shut. The torn tips then grow back and reconnect the network. |

Once a first neuron exists, the network also colonises the screen on its own.

## How it works

- **One file, no dependencies, no build step.** `neural-network.js` is plain ES5 in a single IIFE. It draws on the `<canvas id="network">` of `index.html`.
- **One loop.** A single `requestAnimationFrame` loop runs fixed update steps, then draw steps. It pauses while the tab is hidden.
- **Canvas layers and baking.** Finished neurons and axons are drawn once into off-screen layers (a sharp one and a pre-blurred deep one) and copied to the screen each frame; only what still grows or moves is drawn live.
- **Budget from the screen area.** The network grows on its own up to about one neuron per 10,000 px² of screen, so a phone and a large monitor both end up evenly filled. Resting and retracing can add a few more, up to a hard ceiling.
- **Error boundary.** Every callback the browser makes into the animation goes through one guard: if anything throws, the animation stops and the canvas is hidden instead of freezing.
- **Reduced motion.** With `prefers-reduced-motion: reduce`, nothing is drawn.
- **Read-only hook.** `window.NeuralNetwork.stats()` returns the current counts (neurons, budget, synapses, impulses, fps and more); `window.NeuralNetwork.version` gives the version. The smoke test reads it.

## Realism

The elements are biological ones: dendrites with spines; axons that end in boutons at synapses on dendrites, with side branches; a short synaptic delay before the next neuron answers; myelin sleeves with saltatory conduction, the impulse jumping from node to node; about one neuron in five an inhibitory interneuron that silences the cell that recruited it; a capillary mesh with no blind end, whose blood runs faster near neurons that have just fired (neurovascular coupling); astrocytes holding the capillaries; two focus depths, a sharp plane and a blurred deeper one; and ratios per neuron between these elements modelled on real cortex.

**Not real, on purpose:** signals run both ways along an axon and follow your hand; each connection is one axon of its own; the density is far lower than in real tissue; everything is far slower than real; and it is all blue.

## Settings

The values most worth changing sit at the top of `neural-network.js`, in the **Settings** section: the palette, the density (area per neuron, minimum and maximum budget, hard ceiling), the growth pace and the impulse speeds. The background colour is in the `<style>` block of `index.html`.

## How it was made

Directed by [Sven Enters](https://sven.ente.rs). Written by two AI models, Claude Fable 5.2 and Claude Opus 5.5, in Claude Code at high effort with ultracode, a mode where several agents work in parallel and check one another. The human gave the brief, the taste and the refusals, and asked for code that is readable, reviewed and tested.

## Licence

MIT, see [LICENSE](LICENSE).
