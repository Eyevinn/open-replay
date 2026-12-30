import { randomUUID } from 'node:crypto';
import { keyerParts, type LayerAddresses } from './graphics-keyer.js';
import { SW, switcherInput } from './switcher.js';

export { SW };

/** The two groups of a replay flow (ADR-0019): `a` is the group named `studio-<id>`, `b` the one named `studio-<id>-prv`. Which of them is on air (PGM) is a role, kept by `onAir`. */
export type Side = 'a' | 'b';
export const SIDES: Side[] = ['a', 'b'];

export interface PlaybackMember {
  streamId: string;
  label: string;
}

export interface PlaybackRequest {
  groupId: string;
  name: string;
  /** Where the program goes, an SRT address such as srt://127.0.0.1:5031?mode=caller. Without one the flow has no SRT output and no encoder for it. */
  srtUri?: string;
  members: PlaybackMember[];
  /** The group on air to start with (ADR-0019): the switcher's program starts on its first camera, preview on the other group's. `a` when left out. */
  onAir?: Side;
  /** The live margin in ms. The clip players carry it too, so a group that goes live through its clip player keeps the cameras' margin (else Strom computes its own, about 600 ms less than 1500). */
  liveMarginMs?: number;
  /**
   * How many audio tracks the program output carries, each camera track on its own (#268). It needs a Strom with `audio_out_tracks` on the
   * media player and the strip switcher (Eyevinn/strom#1664). 0 or left out: one stereo mix, and a flow without any track pads.
   */
  audioTracks?: number;
  /** The graphics on the program's layers. None: the flow has nothing for graphics. */
  graphics?: LayerAddresses;
}

/** The replay group of a studio group's media players. Unique per group, so two replays never share a timeline. */
export const replayGroupOf = (groupId: string) => `studio-${groupId}`;

/**
 * A replay is ONE Strom flow with two groups, `a` and `b` (ADR-0019). The groups keep the names the two flows had under ADR-0013: group `a`
 * is the replay group `studio-<id>`, group `b` is `studio-<id>-prv`. They are physical; PGM and PRV are roles (see `roles.ts`).
 * Every route still takes the PGM screen's id (`<id>`) or the PRV screen's (`<id>-prv`); the backend maps each to the group that holds the role.
 */
export const PRV_SUFFIX = '-prv';
export const prvGroupOf = (groupId: string) => `${groupId}${PRV_SUFFIX}`;
export const isPrvGroup = (groupId: string) => groupId.endsWith(PRV_SUFFIX);
/** The id of the replay: the id itself for the PGM screen's or group a's, the id without the suffix for the PRV screen's or group b's. */
export const baseGroupOf = (groupId: string) => (isPrvGroup(groupId) ? groupId.slice(0, -PRV_SUFFIX.length) : groupId);
/** The id of a group of the replay, as `replayGroupOf` takes it: `<id>` for a, `<id>-prv` for b. */
export const groupIdOfSide = (baseId: string, side: Side) => (side === 'a' ? baseId : prvGroupOf(baseId));

/**
 * Each group has one clip player (ADR-0014, amended by ADR-0019): it plays clips and playlists in a replay group of its own, and its queue
 * plays a playlist gaplessly. The type keeps the `a` the routes and the Studio address it by.
 */
export type ClipPlayer = 'a';
export const CLIP_PLAYERS: ClipPlayer[] = ['a'];
/** The block ids of one group: `cama1`, `cama2`, ... for its cameras (`camb1` for group b), `clipa`. */
export const cameraBlockOf = (side: Side, index: number) => `cam${side}${index + 1}`;
export const clipBlockOf = (side: Side) => `clip${side}`;
/** The ONE switcher of the flow, its strip encoder and its strip WHEP (the strip follows the screen the Studio views, see `switcher.ts`). */
export const STRIP_ENC = 'enc_strip';
export const STRIP_WHEP = 'whep_strip';
export const clipGroupOf = (groupId: string, p: ClipPlayer) => `${replayGroupOf(groupId)}-${p}`;
/** A camera's block id. A replay of the older layouts (ADR-0013) had `cam1`, `cam2`, ...: still recognised, so a status can say it is outdated. The clip player is not a camera. */
export const isCameraBlock = (id: string | undefined) => /^cam[ab]?\d+$/.test(id ?? '');
/** The group a camera block belongs to, or null for one of the older layouts that has no letter. */
export const sideOfCameraBlock = (id: string | undefined): Side | null => (/^cam([ab])\d+$/.exec(id ?? '')?.[1] as Side | undefined) ?? null;
/** The most cameras a replay can have: the strip is 1 or 2 rows of up to 5 tiles. */
export const MAX_CAMERAS = 10;

export type Screen = 'pgm' | 'prv';

/** The ids of the level meters on the program's and the preview's audio, and how often they report, in ms. */
export const METER_PGM = 'meter_pgm';
export const METER_PRV = 'meter_prv';
export const meterOf = (screen: Screen) => (screen === 'pgm' ? METER_PGM : METER_PRV);
export const METER_INTERVAL_MS = 50;
/** In track mode (#271): the meter on track `k` (0-based) of a screen's bus. */
export const trackMeterOf = (screen: Screen, k: number) => `${meterOf(screen)}_${k}`;

/** The strip's tile size, and how many tiles go in a row: one row up to 4 cameras, then two rows of 4, then two of 5 (the block takes 1 or 2 rows). */
export const TILE_WIDTH = 480;
export const TILE_HEIGHT = 270;
export const stripColumns = (cameras: number) => (cameras <= 4 ? cameras : cameras <= 8 ? 4 : 5);

/** The WHEP endpoint of the replay's program (`pgm`, the switcher's `pgm_out`), of its preview (`prv`, its `prv_out`) or of its one strip (`strip`). `groupId` is the replay's id. */
export type EndpointKind = 'pgm' | 'prv' | 'strip';
export const endpointOf = (groupId: string, kind: EndpointKind) => `or-${baseGroupOf(groupId).replace(/[^a-z0-9]/gi, '').slice(-10)}-${kind}`;

/**
 * The Strom flow of a replay: ONE flow, ONE switcher `sw` (a `builtin.strip_switcher` with `buses: 2`, owner's layout of 2026-12-10).
 * Inputs, in this order: the cameras of group a (0..N-1), the cameras of group b (N..2N-1), the clip player of a (2N), the clip player of b (2N+1).
 * Each group has a media player per camera and one clip player; their `follow` wiring is per group. `sw` has two buses: `pgm_out` (program, to the
 * program encoder, WHEP and SRT) and `prv_out` (preview, to its encoder and WHEP), and ONE strip (`strip_out`) of N tiles, with `strip_sets: 2`:
 * set 0 shows the cameras of group a, set 1 those of group b, and the backend moves `strip_set` to follow the screen the Studio views.
 * Audio hangs off `audio_pgm_out` and `audio_prv_out` (ADR-0018). `encoderPreference` is passed to every encoder.
 * With `audioTracks` N (#268) each player also feeds its N track pads to the switcher, and the SRT output carries `audio_pgm_out_<k>` as its
 * audio track k, in place of the mix. Each track pad of both buses has a meter of its own as well (#271), inline: the SRT encoder of a track
 * takes it from that meter, and so does the browser output (#272), which carries the N tracks apart, one Opus encoder each, instead of the mix.
 * The summed meters stay on the summed pads.
 */
/** The id of the encoder of track `k` for a screen's browser output (#272). */
export const trackEncoderOf = (screen: 'pgm' | 'prv', k: number) => `aenc_${screen}_${k}`;

export type EncoderPreference = 'auto' | 'hardware' | 'software';

export function buildReplayFlow(req: PlaybackRequest, tams: { sourceOf(flowId: string): string; authMode: 'osc' | 'static' }, encoderPreference: EncoderPreference = 'auto') {
  const base = baseGroupOf(req.groupId);
  const onAir = req.onAir ?? 'a';
  const blocks: Record<string, unknown>[] = [];
  const links: { from: string; to: string }[] = [];
  const n = req.members.length;
  const first = req.members[0]!;
  const tracks = Array.from({ length: req.audioTracks ?? 0 }, (_, k) => k);
  const trackMode = tracks.length > 0 ? { audio_out_tracks: tracks.length } : {};
  /** A player's sound into its switcher input: the summed pad, then each track on its own. */
  const audioLinks = (id: string, input: number) => [
    { from: `${id}:audio_out`, to: `${SW}:audio_in_${input}` },
    ...tracks.map((k) => ({ from: `${id}:audio_out_${k}`, to: `${SW}:audio_in_${input}_${k}` })),
  ];
  SIDES.forEach((side, s) => {
    const groupId = groupIdOfSide(base, side);
    const group = replayGroupOf(groupId);
    const y0 = s * 900;
    req.members.forEach((m, i) => {
      const id = cameraBlockOf(side, i);
      const input = switcherInput(side, i, n)!;
      blocks.push({
        id,
        block_definition_id: 'builtin.media_player',
        name: m.label,
        // layout_changes: a camera may change picture size over time (Open Live no longer scales every input to one size), and the Media Player then sends new caps instead of refusing the segment. Needs Strom's feat/replay-strip-block (the property is new there).
        // 25 fps is what the switcher runs at. A 50 or 60 fps source would otherwise push frames it discards into every consumer.
        properties: { mode: 'timeline', group, source: tams.sourceOf(m.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true, layout_changes: true, ...trackMode },
        position: { x: 100, y: y0 + 80 + i * 160 },
      });
      links.push({ from: `${id}:video_out`, to: `${SW}:video_in_${input}` }, ...audioLinks(id, input));
    });
    // The clip player. A new group starts paused, and a clip is cued onto it later, so the source here is only a place to start: the first camera.
    CLIP_PLAYERS.forEach((p) => {
      const id = clipBlockOf(side);
      const input = switcherInput(side, n, n)!;
      blocks.push({
        id,
        block_definition_id: 'builtin.media_player',
        name: 'Clip',
        properties: { mode: 'timeline', group: clipGroupOf(groupId, p), source: tams.sourceOf(first.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true, layout_changes: true,
          // A clip player is not live: with the default (true), forward play after an uncue or a seek out of the cue could pull its group to live. It starts paused.
          follow_live: false, ...(req.liveMarginMs !== undefined ? { live_margin_ms: req.liveMarginMs } : {}), ...trackMode },
        position: { x: 100, y: y0 + 80 + n * 160 },
      });
      links.push({ from: `${id}:video_out`, to: `${SW}:video_in_${input}` }, ...audioLinks(id, input));
    });
  });
  const other = onAir === 'a' ? 'b' : 'a';
  blocks.push(
    // The one switcher. Program starts on the first camera of the group on air, preview on the first camera of the other; the backend sets and checks them once the flow plays.
    { id: SW, block_definition_id: 'builtin.strip_switcher', name: 'Switcher',
      properties: { num_inputs: 2 * n + 2, strip_inputs: n, strip_sets: 2, buses: 2, columns: stripColumns(n), tile_width: TILE_WIDTH, tile_height: TILE_HEIGHT,
        program: switcherInput(onAir, 0, n), preview: switcherInput(other, 0, n), strip_set: onAir === 'a' ? 0 : 1,
        pgm_framerate: '25/1', pgm_resolution: '1280x720', strip_framerate: '25/1', audio: true, ...trackMode },
      position: { x: 400, y: 700 } },
    // One encode of the strip for the operator's browser: not one per camera.
    { id: STRIP_ENC, block_definition_id: 'builtin.videoenc', name: 'Enc strip', properties: { encoder_preference: encoderPreference, bitrate: 6000 }, position: { x: 700, y: 120 } },
    { id: STRIP_WHEP, block_definition_id: 'builtin.whep_output', name: 'Strip WHEP', properties: { num_audio_tracks: 0, endpoint_id: endpointOf(base, 'strip') }, position: { x: 950, y: 120 } },
    { id: 'enc_pgm', block_definition_id: 'builtin.videoenc', name: 'Enc program', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 1300, y: 500 } },
    // Audio is on the buses only (ADR-0018): Opus for the browser, AAC for SRT. The strip is video only.
    // The level meters (Strom's `builtin.meter`, inline). Their MeterData events carry the block id as `element_id`.
    { id: METER_PGM, block_definition_id: 'builtin.meter', name: 'Program meter', properties: { interval: METER_INTERVAL_MS }, position: { x: 1150, y: 560 } },
    { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', name: 'Program WHEP', properties: { num_audio_tracks: Math.max(1, tracks.length), endpoint_id: endpointOf(base, 'pgm') }, position: { x: 1550, y: 500 } },
    { id: 'enc_prv', block_definition_id: 'builtin.videoenc', name: 'Enc preview', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 1300, y: 1300 } },
    { id: METER_PRV, block_definition_id: 'builtin.meter', name: 'Preview meter', properties: { interval: METER_INTERVAL_MS }, position: { x: 1150, y: 1360 } },
    { id: 'whep_prv', block_definition_id: 'builtin.whep_output', name: 'Preview WHEP', properties: { num_audio_tracks: Math.max(1, tracks.length), endpoint_id: endpointOf(base, 'prv') }, position: { x: 1550, y: 1300 } },
  );
  // Graphics are keyed onto the program picture between the switcher and both program encoders; the sound stays on the switcher.
  const keyer = keyerParts(req.graphics ?? {}, `${SW}:pgm_out`);
  const program = keyer?.programFrom ?? `${SW}:pgm_out`;
  if (keyer) {
    blocks.push(...keyer.blocks);
    links.push(...keyer.links);
  }
  if (req.srtUri) {
    // The program's sound on its way out: the mix through the meter, or one encoder per track straight from the switcher's track pads.
    const air = tracks.length === 0
      ? [{ id: 'aenc_air', name: 'Audio enc air', from: `${METER_PGM}:audio_out`, y: 480 }]
      : tracks.map((k) => ({ id: `aenc_air_${k}`, name: `Audio enc air ${k + 1}`, from: `${trackMeterOf('pgm', k)}:audio_out`, y: 360 - k * 60 }));
    blocks.push(
      ...air.map((a) => ({ id: a.id, block_definition_id: 'builtin.audioenc', name: a.name, properties: { codec: 'aac' }, position: { x: 1300, y: a.y } })),
      { id: 'enc_air', block_definition_id: 'builtin.videoenc', name: 'Enc air', properties: { bitrate: 10000, encoder_preference: encoderPreference, keyframe_interval: 50, quality_preset: 'medium', rate_control: 'cbr' }, position: { x: 1300, y: 420 } },
      { id: 'srt_air', block_definition_id: 'builtin.mpegtssrt_output', name: 'SRT out', properties: { latency: 200, num_audio_tracks: air.length, num_video_tracks: 1, srt_uri: req.srtUri }, position: { x: 1550, y: 420 } },
    );
    links.push(
      { from: program, to: 'q_air:sink' },
      { from: 'q_air:src', to: 'enc_air:video_in' },
      { from: 'enc_air:encoded_out', to: 'srt_air:video_in' },
      ...air.flatMap((a, k) => [{ from: a.from, to: `${a.id}:audio_in` }, { from: `${a.id}:encoded_out`, to: `srt_air:audio_in_${k}` }]),
    );
  }
  links.push(
    // The one strip: the cameras of the group the Studio views (`strip_set`), one encode, one WHEP.
    { from: `${SW}:strip_out`, to: `${STRIP_ENC}:video_in` },
    { from: `${STRIP_ENC}:encoded_out`, to: `${STRIP_WHEP}:video_in` },
    // The same program picture for the browser, from its own lower-bitrate encoder: the SRT encoder is untouched.
    { from: program, to: 'enc_pgm:video_in' },
    { from: 'enc_pgm:encoded_out', to: 'whep_pgm:video_in' },
    // The program's audio goes through the level meter on its way to both encoders: the block is inline (audio_in to audio_out) and fans out like pgm_out.
    { from: `${SW}:audio_pgm_out`, to: `${METER_PGM}:audio_in` },
    // The preview bus: its own encoders, WHEP and meter.
    { from: `${SW}:prv_out`, to: 'enc_prv:video_in' },
    { from: 'enc_prv:encoded_out', to: 'whep_prv:video_in' },
    { from: `${SW}:audio_prv_out`, to: `${METER_PRV}:audio_in` },
  );
  const elements: Record<string, unknown>[] = !req.srtUri ? [] : [{ id: 'q_air', element_type: 'queue', properties: { leaky: 'downstream', 'max-size-buffers': 0, 'max-size-bytes': 0, 'max-size-time': 1_000_000_000 }, position: [1150, 420] }];
  if (keyer) elements.push(...keyer.elements);
  // A meter's output left open would fail the flow: one that nothing takes further ends in a fakesink.
  const endInSink = (id: string, position: [number, number]) => {
    elements.push({ id: `end_${id}`, element_type: 'fakesink', properties: { sync: false, async: false }, position });
    links.push({ from: `${id}:audio_out`, to: `end_${id}:sink` });
  };
  // One meter per track pad of each bus (#271), and the browser output's sound: the mix through the summed meter, or in track mode (#272) each
  // track through its meter and an Opus encoder of its own, so the operator's headphones can leave a track out.
  (['pgm', 'prv'] as const).forEach((screen, s) => {
    const whep = `whep_${screen}`;
    const meter = screen === 'pgm' ? METER_PGM : METER_PRV;
    const name = screen === 'pgm' ? 'program' : 'preview';
    const y = 560 + s * 800;
    const browser = (id: string, label: string, from: string, pad: string, at: number) => {
      blocks.push({ id, block_definition_id: 'builtin.audioenc', name: label, properties: { codec: 'opus' }, position: { x: 1300, y: at } });
      links.push({ from, to: `${id}:audio_in` }, { from: `${id}:encoded_out`, to: `${whep}:${pad}` });
    };
    if (tracks.length === 0) browser(`aenc_${screen}`, `Audio enc ${name}`, `${meter}:audio_out`, 'audio_in', y);
    else endInSink(meter, [1350, y]);
    tracks.forEach((k) => {
      const id = trackMeterOf(screen, k);
      const position = { x: 700, y: y + k * 60 };
      blocks.push({ id, block_definition_id: 'builtin.meter', name: `${screen === 'pgm' ? 'Program' : 'Preview'} meter ${k + 1}`, properties: { interval: METER_INTERVAL_MS }, position });
      links.push({ from: `${SW}:audio_${screen}_out_${k}`, to: `${id}:audio_in` });
      browser(trackEncoderOf(screen, k), `Audio enc ${name} ${k + 1}`, `${id}:audio_out`, k === 0 ? 'audio_in' : `audio_in_${k}`, y + k * 60);
    });
  });
  return {
    id: randomUUID(),
    name: `Open Replay: ${req.name}`,
    properties: { description: `Open Replay group ${base}`, ephemeral: false },
    elements,
    blocks,
    links,
  };
}
