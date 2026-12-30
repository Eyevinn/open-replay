/**
 * Where graphics are keyed onto program: THE one place that knows which Strom block does it, so it can be replaced (for example by DSK inputs on
 * the strip switcher) without changing the API. Today it is a `builtin.vision_mixer` after the switcher's program bus, used only for its
 * DSK inputs, with a `builtin.html_input` (Chromium) per layer. It is in the flow only when the replay set has a graphic.
 */
import { graphicRenderAddress } from './graphic-address.js';
import { StromTooOldError, type StromClient, type StromReply } from './strom.js';

/** DSK 1 and DSK 2; 2 lies on top of 1. */
export const LAYERS = [1, 2] as const;
export type Layer = (typeof LAYERS)[number];
/** The address of the graphic on each layer that has one. */
export type LayerAddresses = Partial<Record<Layer, string>>;

const KEYER = 'gfx';
const sourceOf = (layer: Layer) => `${KEYER}_dsk${layer}`;
const PGM_WIDTH = 1280;
const PGM_HEIGHT = 720;

/** The parts to add to a replay flow, and the pad program is taken from after them. Null without a graphic. */
export function keyerParts(graphics: LayerAddresses, programFrom: string) {
  const used = LAYERS.filter((l) => graphics[l] !== undefined);
  if (used.length === 0) return null;
  const blocks: Record<string, unknown>[] = [{
    id: KEYER,
    block_definition_id: 'builtin.vision_mixer',
    name: 'Graphics',
    // Two inputs is the mixer's minimum; only the first is linked. Its multiview is not used, so it is as small and slow as it gets.
    properties: {
      num_inputs: 2, initial_pgm_input: 0, num_dsk_inputs: Math.max(...used),
      pgm_resolution: `${PGM_WIDTH}x${PGM_HEIGHT}`, pgm_framerate: '25/1', multiview_resolution: '640x360', multiview_framerate: '10/1',
    },
    position: { x: 800, y: 700 },
  }];
  const links = [{ from: programFrom, to: `${KEYER}:video_in_0` }, { from: `${KEYER}:multiview_out`, to: `end_${KEYER}:sink` }];
  for (const layer of used) {
    blocks.push({
      id: sourceOf(layer),
      block_definition_id: 'builtin.html_input',
      name: `DSK ${layer}`,
      properties: { url: graphicRenderAddress(graphics[layer]!, PGM_WIDTH, PGM_HEIGHT), width: PGM_WIDTH, height: PGM_HEIGHT, framerate: 25 },
      position: { x: 550, y: 800 + layer * 100 },
    });
    links.push({ from: `${sourceOf(layer)}:video_out`, to: `${KEYER}:dsk_in_${layer - 1}` });
  }
  const elements = [{ id: `end_${KEYER}`, element_type: 'fakesink', properties: { sync: false, async: false }, position: [1000, 800] }];
  return { blocks, links, elements, programFrom: `${KEYER}:pgm_out` };
}

/** Whether a flow was built with a graphic on the layer. */
export const hasLayer = (blocks: { id: string }[] | undefined, layer: Layer) => (blocks ?? []).some((b) => b.id === sourceOf(layer));

/** Show or hide a layer of a running flow. */
export async function setKeyerLayer(strom: StromClient, flowId: string, layer: Layer, enabled: boolean, timeoutMs: number): Promise<void> {
  const res = await strom.request(`/api/flows/${flowId}/blocks/${KEYER}/dsk`, { method: 'POST', json: { dsk: layer, enabled }, timeoutMs });
  if (!res.ok) throw new Error(`Strom would not turn DSK ${layer} ${enabled ? 'on' : 'off'} (${res.status}).`);
}

/** Refuses (a `StromTooOldError`) a Strom without Chromium, before anything is created. A check that cannot be made is an error, never a pass. */
export async function requireKeyer(strom: StromClient, timeoutMs: number): Promise<void> {
  let res: StromReply;
  try {
    res = await strom.request('/api/elements/cefsrc', { timeoutMs });
  } catch (err) {
    throw new Error(`Could not check whether this Strom can show graphics: ${err instanceof Error ? err.message : String(err)}. Nothing was started.`);
  }
  if (res.status === 404) throw new StromTooOldError('This Strom cannot show graphics: it was built without Chromium (no cefsrc element). Use a strom-full image, or remove the graphics from the replay. Nothing was started.');
  if (!res.ok) throw new Error(`Could not check whether this Strom can show graphics: it answered ${res.status}. Nothing was started.`);
}
