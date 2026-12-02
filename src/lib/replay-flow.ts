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
  /** Which of the replay's two flows this is; PGM when left out. It only names the flow and its mixer: build the PRV one with the PRV group id and no `srtUri`. */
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

/** The two clip players of a replay flow (ADR-0002): they play clips and playlists, each in a replay group of its own. */
export type ClipPlayer = 'a' | 'b';
export const CLIP_PLAYERS: ClipPlayer[] = ['a', 'b'];
export const clipBlockOf = (p: ClipPlayer) => `clip${p.toUpperCase()}`;
export const clipGroupOf = (groupId: string, p: ClipPlayer) => `${replayGroupOf(groupId)}-${p}`;
/** A camera's block id: `cam1`, `cam2`, ... The clip players are not cameras. */
export const isCameraBlock = (id: string | undefined) => /^cam\d+$/.test(id ?? '');
/** The mixer input of a clip player: after the N cameras, A then B. */
export const clipInputOf = (cameras: number, p: ClipPlayer) => cameras + CLIP_PLAYERS.indexOf(p);
/** The most cameras a replay can have: the vision mixer has 16 inputs and the two clip players take two. */
export const MAX_CAMERAS = 14;

/** The id of the mixer block, which the cut calls address. */
export const MIXER_BLOCK = 'vm';

/** The WHEP endpoint of a flow's program (`pgm`), or of one of its sources (`cam1`, `cam2`, ...). */
export const endpointOf = (groupId: string, kind: 'pgm' | `cam${number}`) => `or-${groupId.replace(/[^a-z0-9]/gi, '').slice(-10)}-${kind}`;

/**
 * The Strom flow that replays one group: a media player per stream, each with its own WHEP video (the strip of sources); two
 * clip players (A and B) for clips and playlists; a mixer that cuts between the cameras and the two clip players; its program
 * goes out as WHEP video for the browser and, when `srtUri` is set, over SRT. PGM and PRV are two such flows (ADR-0013); only
 * PGM has an SRT output. `encoderPreference` is passed to every encoder.
 */
export type EncoderPreference = 'auto' | 'hardware' | 'software';

export function buildReplayFlow(req: PlaybackRequest, tamsHost: string, encoderPreference: EncoderPreference = 'auto') {
  const group = replayGroupOf(req.groupId);
  const blocks: Record<string, unknown>[] = [];
  const links: { from: string; to: string }[] = [];
  req.members.forEach((m, i) => {
    blocks.push({
      id: `cam${i + 1}`,
      block_definition_id: 'builtin.media_player',
      name: m.label,
      // 25 fps is what the mixers run at. A 50 or 60 fps source would otherwise push frames the mixers discard into every consumer.
      properties: { mode: 'timeline', group, source: `tams+https://${tamsHost}/flows/${m.streamId}`, auth_mode: 'osc', output_framerate: '25/1', num_audio_tracks: 0 },
      position: { x: 100, y: 80 + i * 160 },
    });
    links.push({ from: `cam${i + 1}:video_out`, to: `${MIXER_BLOCK}:video_in_${i}` });
    // The same picture to the operator's browser: the strip of sources.
    blocks.push(
      { id: `enc_cam${i + 1}`, block_definition_id: 'builtin.videoenc', name: `Enc ${m.label}`, properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 400, y: 80 + i * 160 } },
      { id: `whep_cam${i + 1}`, block_definition_id: 'builtin.whep_output', name: `${m.label} WHEP`, properties: { num_audio_tracks: 0, endpoint_id: endpointOf(req.groupId, `cam${i + 1}`) }, position: { x: 650, y: 80 + i * 160 } },
    );
    links.push({ from: `cam${i + 1}:video_out`, to: `enc_cam${i + 1}:video_in` }, { from: `enc_cam${i + 1}:encoded_out`, to: `whep_cam${i + 1}:video_in` });
  });
  // The clip players. A new group starts paused, and a clip is cued onto it later, so the source here is only a place to start: the first camera.
  const first = req.members[0]!;
  const n = req.members.length;
  CLIP_PLAYERS.forEach((p, k) => {
    const id = clipBlockOf(p);
    blocks.push({
      id,
      block_definition_id: 'builtin.media_player',
      name: `Clip ${p.toUpperCase()}`,
      properties: { mode: 'timeline', group: clipGroupOf(req.groupId, p), source: `tams+https://${tamsHost}/flows/${first.streamId}`, auth_mode: 'osc', output_framerate: '25/1', num_audio_tracks: 0,
        // A clip player is not live: with the default (true), forward play after an uncue or a seek out of the cue could pull its group to live. It starts paused.
        follow_live: false },
      position: { x: 100, y: 80 + (n + k) * 160 },
    });
    links.push({ from: `${id}:video_out`, to: `${MIXER_BLOCK}:video_in_${clipInputOf(n, p)}` });
  });
  const labels = Object.fromEntries([...req.members.map((m) => m.label), ...CLIP_PLAYERS.map((p) => `Clip ${p.toUpperCase()}`)].map((l, i) => [`input_${i}_label`, l]));
  blocks.push(
    { id: MIXER_BLOCK, block_definition_id: 'builtin.vision_mixer', name: req.screen === 'prv' ? 'PRV mixer' : 'Replay mixer', properties: { num_inputs: n + CLIP_PLAYERS.length, pgm_framerate: '25/1', pgm_resolution: '1280x720', ...labels }, position: { x: 400, y: 160 } },
    { id: 'enc_pgm', block_definition_id: 'builtin.videoenc', name: 'Enc program', properties: { encoder_preference: encoderPreference, bitrate: 3000 }, position: { x: 700, y: 500 } },
    { id: 'whep_pgm', block_definition_id: 'builtin.whep_output', name: 'Program WHEP', properties: { num_audio_tracks: 0, endpoint_id: endpointOf(req.groupId, 'pgm') }, position: { x: 950, y: 500 } },
  );
  if (req.srtUri) {
    blocks.push(
      { id: 'enc_air', block_definition_id: 'builtin.videoenc', name: 'Enc air', properties: { bitrate: 10000, encoder_preference: encoderPreference, keyframe_interval: 50, quality_preset: 'medium', rate_control: 'cbr' }, position: { x: 700, y: 420 } },
      { id: 'srt_air', block_definition_id: 'builtin.mpegtssrt_output', name: 'SRT out', properties: { latency: 200, num_audio_tracks: 0, num_video_tracks: 1, srt_uri: req.srtUri }, position: { x: 950, y: 420 } },
    );
    links.push(
      { from: `${MIXER_BLOCK}:pgm_out`, to: 'q_air:sink' },
      { from: 'q_air:src', to: 'enc_air:video_in' },
      { from: 'enc_air:encoded_out', to: 'srt_air:video_in' },
    );
  }
  links.push(
    // The same program picture for the browser, from its own lower-bitrate encoder: the SRT encoder is untouched.
    { from: `${MIXER_BLOCK}:pgm_out`, to: 'enc_pgm:video_in' },
    { from: 'enc_pgm:encoded_out', to: 'whep_pgm:video_in' },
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
