import { randomUUID } from 'node:crypto';

/** The two groups of a replay flow (ADR-0016): `a` is the group named `studio-<id>`, `b` the one named `studio-<id>-prv`. Which of them is on air (PGM) is a role, kept by `onAir`. */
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
  /** The group on air to start with (ADR-0016): `busP` takes its program, `busV` the other's. `a` when left out. */
  onAir?: Side;
}

/** The replay group of a studio group's media players. Unique per group, so two replays never share a timeline. */
export const replayGroupOf = (groupId: string) => `studio-${groupId}`;

/**
 * A replay is ONE Strom flow with two groups, `a` and `b` (ADR-0016). The groups keep the names the two flows had under ADR-0013: group `a`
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
 * Each group has one clip player (ADR-0014, amended by ADR-0016): it plays clips and playlists in a replay group of its own, and its queue
 * plays a playlist gaplessly. The type keeps the `a` the routes and the Studio address it by.
 */
export type ClipPlayer = 'a';
export const CLIP_PLAYERS: ClipPlayer[] = ['a'];
/** The block ids of one group: `cama1`, `cama2`, ... for its cameras (`camb1` for group b), `clipa`, `ssa`. */
export const cameraBlockOf = (side: Side, index: number) => `cam${side}${index + 1}`;
export const clipBlockOf = (side: Side) => `clip${side}`;
export const stripBlockOf = (side: Side) => `ss${side}`;
export const stripEncOf = (side: Side) => `enc_strip_${side}`;
export const stripWhepOf = (side: Side) => `whep_strip_${side}`;
export const clipGroupOf = (groupId: string, p: ClipPlayer) => `${replayGroupOf(groupId)}-${p}`;
/** A camera's block id. A replay of the older layouts (ADR-0013) had `cam1`, `cam2`, ...: still recognised, so a status can say it is outdated. The clip player is not a camera. */
export const isCameraBlock = (id: string | undefined) => /^cam[ab]?\d+$/.test(id ?? '');
/** The group a camera block belongs to, or null for one of the older layouts that has no letter. */
export const sideOfCameraBlock = (id: string | undefined): Side | null => (/^cam([ab])\d+$/.exec(id ?? '')?.[1] as Side | undefined) ?? null;
/** The strip switcher input of a clip player: after the N cameras. It is on program only: it is not in the strip. */
export const clipInputOf = (cameras: number, p: ClipPlayer) => cameras + CLIP_PLAYERS.indexOf(p);
/** The most cameras a replay can have: the strip is 1 or 2 rows of up to 5 tiles. */
export const MAX_CAMERAS = 10;

/** The final switches (ADR-0016): `busP` feeds the program (WHEP and SRT), `busV` the preview. Input 0 is group a's program, input 1 group b's. They are fixed: a Take changes what they select. */
export const BUS_PGM = 'busP';
export const BUS_PRV = 'busV';
export type Screen = 'pgm' | 'prv';
export const busOf = (screen: Screen) => (screen === 'pgm' ? BUS_PGM : BUS_PRV);
/** The input of a bus that takes a group's program. */
export const busInputOf = (side: Side) => (side === 'a' ? 0 : 1);

/** The ids of the level meters on the program's and the preview's audio, and how often they report, in ms. */
export const METER_PGM = 'meter_pgm';
export const METER_PRV = 'meter_prv';
export const meterOf = (screen: Screen) => (screen === 'pgm' ? METER_PGM : METER_PRV);
export const METER_INTERVAL_MS = 50;

/** The strip's tile size, and how many tiles go in a row: one row up to 4 cameras, then two rows of 4, then two of 5 (the block takes 1 or 2 rows). */
export const TILE_WIDTH = 480;
export const TILE_HEIGHT = 270;
export const stripColumns = (cameras: number) => (cameras <= 4 ? cameras : cameras <= 8 ? 4 : 5);

/** The WHEP endpoint of the replay's program (`pgm`, `busP`), of its preview (`prv`, `busV`), or of the strip of one group (`strip-a`, `strip-b`). `groupId` is the replay's id. */
export type EndpointKind = 'pgm' | 'prv' | 'strip-a' | 'strip-b';
export const endpointOf = (groupId: string, kind: EndpointKind) => `or-${baseGroupOf(groupId).replace(/[^a-z0-9]/gi, '').slice(-10)}-${kind}`;

/**
 * The Strom flow of a replay (ADR-0016): two groups, `a` and `b`, each with a media player per camera, one clip player and a strip switcher
 * (`ssa`, `ssb`) that tiles the cameras side by side into one strip picture (one WHEP video for the browser) and cuts one input to its program.
 * The clip player is an input of the program only, so a clip never shows in the strip. The two final switches `busP` and `busV` take both
 * groups' programs; `busP` goes out as WHEP video for the browser and, when `srtUri` is set, over SRT, `busV` as WHEP video for the preview.
 * Audio hangs off each bus's audio out (ADR-0015). `encoderPreference` is passed to every encoder.
 */
export type EncoderPreference = 'auto' | 'hardware' | 'software';

export function buildReplayFlow(req: PlaybackRequest, tams: { sourceOf(flowId: string): string; authMode: 'osc' | 'static' }, encoderPreference: EncoderPreference = 'auto') {
  const base = baseGroupOf(req.groupId);
  const onAir = req.onAir ?? 'a';
  const blocks: Record<string, unknown>[] = [];
  const links: { from: string; to: string }[] = [];
  const n = req.members.length;
  const first = req.members[0]!;
  SIDES.forEach((side, s) => {
    const groupId = groupIdOfSide(base, side);
    const group = replayGroupOf(groupId);
    const ss = stripBlockOf(side);
    const y0 = s * 900;
    req.members.forEach((m, i) => {
      const id = cameraBlockOf(side, i);
      blocks.push({
        id,
        block_definition_id: 'builtin.media_player',
        name: m.label,
        // 25 fps is what the strip switcher runs at. A 50 or 60 fps source would otherwise push frames it discards into every consumer.
        properties: { mode: 'timeline', group, source: tams.sourceOf(m.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true },
        position: { x: 100, y: y0 + 80 + i * 160 },
      });
      links.push({ from: `${id}:video_out`, to: `${ss}:video_in_${i}` }, { from: `${id}:audio_out`, to: `${ss}:audio_in_${i}` });
    });
    // The clip player. A new group starts paused, and a clip is cued onto it later, so the source here is only a place to start: the first camera.
    CLIP_PLAYERS.forEach((p) => {
      const id = clipBlockOf(side);
      blocks.push({
        id,
        block_definition_id: 'builtin.media_player',
        name: 'Clip',
        properties: { mode: 'timeline', group: clipGroupOf(groupId, p), source: tams.sourceOf(first.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true,
          // A clip player is not live: with the default (true), forward play after an uncue or a seek out of the cue could pull its group to live. It starts paused.
          follow_live: false },
        position: { x: 100, y: y0 + 80 + n * 160 },
      });
      links.push({ from: `${id}:video_out`, to: `${ss}:video_in_${clipInputOf(n, p)}` }, { from: `${id}:audio_out`, to: `${ss}:audio_in_${clipInputOf(n, p)}` });
    });
    blocks.push(
      // The cameras are inputs 0..n-1 and in the strip; the clip player is input n, on program only. Input 0 is on program to start with.
      { id: ss, block_definition_id: 'builtin.strip_switcher', name: `Strip ${side.toUpperCase()}`,
        properties: { num_inputs: n + CLIP_PLAYERS.length, strip_inputs: n, columns: stripColumns(n), tile_width: TILE_WIDTH, tile_height: TILE_HEIGHT, program: 0, pgm_framerate: '25/1', pgm_resolution: '1280x720', strip_framerate: '25/1', audio: true },
        position: { x: 400, y: y0 + 160 } },
      // One encode for each group's whole strip, for the operator's browser: not one per camera.
      { id: stripEncOf(side), block_definition_id: 'builtin.videoenc', name: `Enc strip ${side.toUpperCase()}`, properties: { encoder_preference: encoderPreference, bitrate: 6000 }, position: { x: 700, y: y0 + 120 } },
      { id: stripWhepOf(side), block_definition_id: 'builtin.whep_output', name: `Strip ${side.toUpperCase()} WHEP`, properties: { num_audio_tracks: 0, endpoint_id: endpointOf(base, side === 'a' ? 'strip-a' : 'strip-b') }, position: { x: 950, y: y0 + 120 } },
    );
    links.push({ from: `${ss}:strip_out`, to: `${stripEncOf(side)}:video_in` }, { from: `${stripEncOf(side)}:encoded_out`, to: `${stripWhepOf(side)}:video_in` });
    // Each group's program goes to both buses, with its audio.
    for (const bus of [BUS_PGM, BUS_PRV]) {
      links.push({ from: `${ss}:pgm_out`, to: `${bus}:video_in_${busInputOf(side)}` }, { from: `${ss}:audio_pgm_out`, to: `${bus}:audio_in_${busInputOf(side)}` });
    }
  });
  const busProps = (program: number) => ({ num_inputs: 2, strip_inputs: 2, columns: 2, tile_width: 160, tile_height: 90, program, pgm_framerate: '25/1', pgm_resolution: '1280x720', strip_framerate: '25/1', audio: true });
  blocks.push(
    // The final switches. `busP` starts on the group on air, `busV` on the other; the backend sets and checks them again once the flow plays.
    { id: BUS_PGM, block_definition_id: 'builtin.strip_switcher', name: 'Program bus', properties: busProps(busInputOf(onAir)), position: { x: 1000, y: 300 } },
    { id: BUS_PRV, block_definition_id: 'builtin.strip_switcher', name: 'Preview bus', properties: busProps(busInputOf(onAir === 'a' ? 'b' : 'a')), position: { x: 1000, y: 1200 } },
    { id: 'enc_pgm', block_definition_id: 'builtin.videoenc', name: 'Enc program', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 1300, y: 500 } },
    // Audio is on the buses only (ADR-0015, ADR-0016): Opus for the browser, AAC for SRT. The strips are video only.
    // The level meters (Strom's `builtin.meter`, inline). Their MeterData events carry the block id as `element_id`.
    { id: METER_PGM, block_definition_id: 'builtin.meter', name: 'Program meter', properties: { interval: METER_INTERVAL_MS }, position: { x: 1150, y: 560 } },
    { id: 'aenc_pgm', block_definition_id: 'builtin.audioenc', name: 'Audio enc program', properties: { codec: 'opus' }, position: { x: 1300, y: 560 } },
    { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', name: 'Program WHEP', properties: { num_audio_tracks: 1, endpoint_id: endpointOf(base, 'pgm') }, position: { x: 1550, y: 500 } },
    { id: 'enc_prv', block_definition_id: 'builtin.videoenc', name: 'Enc preview', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 1300, y: 1300 } },
    { id: METER_PRV, block_definition_id: 'builtin.meter', name: 'Preview meter', properties: { interval: METER_INTERVAL_MS }, position: { x: 1150, y: 1360 } },
    { id: 'aenc_prv', block_definition_id: 'builtin.audioenc', name: 'Audio enc preview', properties: { codec: 'opus' }, position: { x: 1300, y: 1360 } },
    { id: 'whep_prv', block_definition_id: 'builtin.whep_output', name: 'Preview WHEP', properties: { num_audio_tracks: 1, endpoint_id: endpointOf(base, 'prv') }, position: { x: 1550, y: 1300 } },
  );
  if (req.srtUri) {
    blocks.push(
      { id: 'aenc_air', block_definition_id: 'builtin.audioenc', name: 'Audio enc air', properties: { codec: 'aac' }, position: { x: 1300, y: 480 } },
      { id: 'enc_air', block_definition_id: 'builtin.videoenc', name: 'Enc air', properties: { bitrate: 10000, encoder_preference: encoderPreference, keyframe_interval: 50, quality_preset: 'medium', rate_control: 'cbr' }, position: { x: 1300, y: 420 } },
      { id: 'srt_air', block_definition_id: 'builtin.mpegtssrt_output', name: 'SRT out', properties: { latency: 200, num_audio_tracks: 1, num_video_tracks: 1, srt_uri: req.srtUri }, position: { x: 1550, y: 420 } },
    );
    links.push(
      { from: `${BUS_PGM}:pgm_out`, to: 'q_air:sink' },
      { from: 'q_air:src', to: 'enc_air:video_in' },
      { from: 'enc_air:encoded_out', to: 'srt_air:video_in' },
      { from: `${METER_PGM}:audio_out`, to: 'aenc_air:audio_in' },
      { from: 'aenc_air:encoded_out', to: 'srt_air:audio_in_0' },
    );
  }
  links.push(
    // The same program picture for the browser, from its own lower-bitrate encoder: the SRT encoder is untouched.
    { from: `${BUS_PGM}:pgm_out`, to: 'enc_pgm:video_in' },
    { from: 'enc_pgm:encoded_out', to: 'whep_pgm:video_in' },
    // The program's audio goes through the level meter on its way to both encoders: the block is inline (audio_in to audio_out) and fans out like pgm_out.
    { from: `${BUS_PGM}:audio_pgm_out`, to: `${METER_PGM}:audio_in` },
    { from: `${METER_PGM}:audio_out`, to: 'aenc_pgm:audio_in' },
    { from: 'aenc_pgm:encoded_out', to: 'whep_pgm:audio_in' },
    // The preview bus: its own encoders, WHEP and meter.
    { from: `${BUS_PRV}:pgm_out`, to: 'enc_prv:video_in' },
    { from: 'enc_prv:encoded_out', to: 'whep_prv:video_in' },
    { from: `${BUS_PRV}:audio_pgm_out`, to: `${METER_PRV}:audio_in` },
    { from: `${METER_PRV}:audio_out`, to: 'aenc_prv:audio_in' },
    { from: 'aenc_prv:encoded_out', to: 'whep_prv:audio_in' },
  );
  const elements = !req.srtUri ? [] : [{ id: 'q_air', element_type: 'queue', properties: { leaky: 'downstream', 'max-size-buffers': 0, 'max-size-bytes': 0, 'max-size-time': 1_000_000_000 }, position: [1150, 420] }];
  return {
    id: randomUUID(),
    name: `Open Replay: ${req.name}`,
    properties: { description: `Open Replay group ${base}`, ephemeral: false },
    elements,
    blocks,
    links,
  };
}
