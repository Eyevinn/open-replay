import { randomUUID } from 'node:crypto';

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
  /** Which of the replay's two flows this is; PGM when left out. It only names the flow and its strip switcher: build the PRV one with the PRV group id and no `srtUri`. */
  screen?: 'pgm' | 'prv';
}

/** The replay group of a studio group's media players. Unique per group, so two replays never share a timeline. */
export const replayGroupOf = (groupId: string) => `studio-${groupId}`;

/**
 * A replay is two Strom flows that share nothing: PGM, which goes to air, and PRV, a second replay to look for and prepare a
 * moment on (ADR-0013). The PRV flow is built exactly like the PGM one, under the group id with this suffix, so every route that
 * takes a group id drives either flow.
 */
export const PRV_SUFFIX = '-prv';
export const prvGroupOf = (groupId: string) => `${groupId}${PRV_SUFFIX}`;
export const isPrvGroup = (groupId: string) => groupId.endsWith(PRV_SUFFIX);
/** The group id of the replay a flow belongs to: the id itself for PGM, the id without the suffix for PRV. */
export const baseGroupOf = (groupId: string) => (isPrvGroup(groupId) ? groupId.slice(0, -PRV_SUFFIX.length) : groupId);

/**
 * A replay flow has one clip player (ADR-0013): it plays clips and playlists in a replay group of its own, and its queue plays a
 * playlist gaplessly. Two were needed for a Take; there is no Take. The type keeps the `a` the routes and the Studio address it by.
 */
export type ClipPlayer = 'a';
export const CLIP_PLAYERS: ClipPlayer[] = ['a'];
export const clipBlockOf = (p: ClipPlayer) => `clip${p.toUpperCase()}`;
export const clipGroupOf = (groupId: string, p: ClipPlayer) => `${replayGroupOf(groupId)}-${p}`;
/** A camera's block id: `cam1`, `cam2`, ... The clip player is not a camera. */
export const isCameraBlock = (id: string | undefined) => /^cam\d+$/.test(id ?? '');
/** The strip switcher input of a clip player: after the N cameras. It is on program only: it is not in the strip. */
export const clipInputOf = (cameras: number, p: ClipPlayer) => cameras + CLIP_PLAYERS.indexOf(p);
/** The most cameras a replay can have: the strip is 1 or 2 rows of up to 5 tiles. */
export const MAX_CAMERAS = 10;

/** The id of the level meter on the program's audio, and how often it reports, in ms. */
export const METER_BLOCK = 'meter_pgm';
export const METER_INTERVAL_MS = 50;

/** The id of the strip switcher block, which the cut calls address. */
export const STRIP_BLOCK = 'ss';

/** The strip's tile size, and how many tiles go in a row: one row up to 4 cameras, then two rows of 4, then two of 5 (the block takes 1 or 2 rows). */
export const TILE_WIDTH = 480;
export const TILE_HEIGHT = 270;
export const stripColumns = (cameras: number) => (cameras <= 4 ? cameras : cameras <= 8 ? 4 : 5);

/** The WHEP endpoint of a flow's program (`pgm`), or of its strip of sources (`strip`). */
export const endpointOf = (groupId: string, kind: 'pgm' | 'strip') => `or-${groupId.replace(/[^a-z0-9]/gi, '').slice(-10)}-${kind}`;

/**
 * The Strom flow that replays one group: a media player per camera, one clip player for clips and playlists, and a strip switcher
 * that tiles the cameras side by side into one strip picture (one WHEP video for the browser) and cuts one input to its program.
 * The clip player is an input of the program only, so a clip never shows in the strip. The program goes out as WHEP video for the
 * browser and, when `srtUri` is set, over SRT. PGM and PRV are two such flows (ADR-0013); only PGM has an SRT output.
 * `encoderPreference` is passed to every encoder.
 */
export type EncoderPreference = 'auto' | 'hardware' | 'software';

export function buildReplayFlow(req: PlaybackRequest, tams: { sourceOf(flowId: string): string; authMode: 'osc' | 'static' }, encoderPreference: EncoderPreference = 'auto') {
  const group = replayGroupOf(req.groupId);
  const blocks: Record<string, unknown>[] = [];
  const links: { from: string; to: string }[] = [];
  const n = req.members.length;
  req.members.forEach((m, i) => {
    blocks.push({
      id: `cam${i + 1}`,
      block_definition_id: 'builtin.media_player',
      name: m.label,
      // 25 fps is what the strip switcher runs at. A 50 or 60 fps source would otherwise push frames it discards into every consumer.
      properties: { mode: 'timeline', group, source: tams.sourceOf(m.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true },
      position: { x: 100, y: 80 + i * 160 },
    });
    links.push({ from: `cam${i + 1}:video_out`, to: `${STRIP_BLOCK}:video_in_${i}` }, { from: `cam${i + 1}:audio_out`, to: `${STRIP_BLOCK}:audio_in_${i}` });
  });
  // The clip player. A new group starts paused, and a clip is cued onto it later, so the source here is only a place to start: the first camera.
  const first = req.members[0]!;
  CLIP_PLAYERS.forEach((p) => {
    const id = clipBlockOf(p);
    blocks.push({
      id,
      block_definition_id: 'builtin.media_player',
      name: 'Clip',
      properties: { mode: 'timeline', group: clipGroupOf(req.groupId, p), source: tams.sourceOf(first.streamId), auth_mode: tams.authMode, output_framerate: '25/1', audio: true,
        // A clip player is not live: with the default (true), forward play after an uncue or a seek out of the cue could pull its group to live. It starts paused.
        follow_live: false },
      position: { x: 100, y: 80 + n * 160 },
    });
    links.push({ from: `${id}:video_out`, to: `${STRIP_BLOCK}:video_in_${clipInputOf(n, p)}` }, { from: `${id}:audio_out`, to: `${STRIP_BLOCK}:audio_in_${clipInputOf(n, p)}` });
  });
  blocks.push(
    // The cameras are inputs 0..n-1 and in the strip; the clip player is input n, on program only. Input 0 is on program to start with.
    { id: STRIP_BLOCK, block_definition_id: 'builtin.strip_switcher', name: req.screen === 'prv' ? 'PRV strip' : 'Replay strip',
      properties: { num_inputs: n + CLIP_PLAYERS.length, strip_inputs: n, columns: stripColumns(n), tile_width: TILE_WIDTH, tile_height: TILE_HEIGHT, program: 0, pgm_framerate: '25/1', pgm_resolution: '1280x720', strip_framerate: '25/1', audio: true },
      position: { x: 400, y: 160 } },
    { id: 'enc_pgm', block_definition_id: 'builtin.videoenc', name: 'Enc program', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 700, y: 500 } },
    // Audio is on program only (ADR-0015): Opus for the browser, AAC for SRT. The strip is video only.
    // The level meter of the program's audio (Strom's `builtin.meter`, inline). Its MeterData events carry this block id as `element_id`.
    { id: METER_BLOCK, block_definition_id: 'builtin.meter', name: 'Program meter', properties: { interval: METER_INTERVAL_MS }, position: { x: 550, y: 560 } },
    { id: 'aenc_pgm', block_definition_id: 'builtin.audioenc', name: 'Audio enc program', properties: { codec: 'opus' }, position: { x: 700, y: 560 } },
    { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', name: 'Program WHEP', properties: { num_audio_tracks: 1, endpoint_id: endpointOf(req.groupId, 'pgm') }, position: { x: 950, y: 500 } },
    // One encode for the whole strip, for the operator's browser: not one per camera.
    { id: 'enc_strip', block_definition_id: 'builtin.videoenc', name: 'Enc strip', properties: { encoder_preference: encoderPreference, bitrate: 6000 }, position: { x: 700, y: 120 } },
    { id: 'whep_strip', block_definition_id: 'builtin.whep_output', name: 'Strip WHEP', properties: { num_audio_tracks: 0, endpoint_id: endpointOf(req.groupId, 'strip') }, position: { x: 950, y: 120 } },
  );
  if (req.srtUri) {
    blocks.push(
      { id: 'aenc_air', block_definition_id: 'builtin.audioenc', name: 'Audio enc air', properties: { codec: 'aac' }, position: { x: 700, y: 480 } },
      { id: 'enc_air', block_definition_id: 'builtin.videoenc', name: 'Enc air', properties: { bitrate: 10000, encoder_preference: encoderPreference, keyframe_interval: 50, quality_preset: 'medium', rate_control: 'cbr' }, position: { x: 700, y: 420 } },
      { id: 'srt_air', block_definition_id: 'builtin.mpegtssrt_output', name: 'SRT out', properties: { latency: 200, num_audio_tracks: 1, num_video_tracks: 1, srt_uri: req.srtUri }, position: { x: 950, y: 420 } },
    );
    links.push(
      { from: `${STRIP_BLOCK}:pgm_out`, to: 'q_air:sink' },
      { from: 'q_air:src', to: 'enc_air:video_in' },
      { from: 'enc_air:encoded_out', to: 'srt_air:video_in' },
      { from: `${METER_BLOCK}:audio_out`, to: 'aenc_air:audio_in' },
      { from: 'aenc_air:encoded_out', to: 'srt_air:audio_in_0' },
    );
  }
  links.push(
    // The same program picture for the browser, from its own lower-bitrate encoder: the SRT encoder is untouched.
    { from: `${STRIP_BLOCK}:pgm_out`, to: 'enc_pgm:video_in' },
    { from: 'enc_pgm:encoded_out', to: 'whep_pgm:video_in' },
    // The program's audio goes through the level meter on its way to both encoders: the block is inline (audio_in to audio_out) and fans out like pgm_out.
    { from: `${STRIP_BLOCK}:audio_pgm_out`, to: `${METER_BLOCK}:audio_in` },
    { from: `${METER_BLOCK}:audio_out`, to: 'aenc_pgm:audio_in' },
    { from: 'aenc_pgm:encoded_out', to: 'whep_pgm:audio_in' },
    { from: `${STRIP_BLOCK}:strip_out`, to: 'enc_strip:video_in' },
    { from: 'enc_strip:encoded_out', to: 'whep_strip:video_in' },
  );
  const elements = !req.srtUri ? [] : [{ id: 'q_air', element_type: 'queue', properties: { leaky: 'downstream', 'max-size-buffers': 0, 'max-size-bytes': 0, 'max-size-time': 1_000_000_000 }, position: [560, 420] }];
  return {
    id: randomUUID(),
    name: `Open Replay: ${req.name}${req.screen === 'prv' ? ' (PRV)' : ''}`,
    properties: { description: `Open Replay group ${req.groupId}`, ephemeral: false },
    elements,
    blocks,
    links,
  };
}
