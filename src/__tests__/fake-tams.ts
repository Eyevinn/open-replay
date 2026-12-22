import { isImported } from '../lib/imported.js';
import { TamsHttpError } from '../lib/tams.js';

export const T0 = 1_800_000_000;

/** The group's store: two cameras of different sizes, and the streams an import writes (the test plays Strom's TAMS Output). */
export class FakeTams {
  readonly url = 'https://gw.test';
  readonly host = 'gw.test';
  readonly isOsc = true;
  readonly authMode = 'osc';
  readonly serviceId = 'svc-tams';
  readonly flows = new Map<string, Record<string, any>>();
  readonly segments = new Map<string, string[]>();
  readonly deleted: string[] = [];

  constructor() {
    for (const [id, w, h] of [['cam-1', 1280, 720], ['cam-2', 1920, 1080]] as const) {
      this.flows.set(id, { id, format: 'urn:x-nmos:format:multi', label: id, flow_collection: [{ id: `${id}-v`, role: 'video' }] });
      this.flows.set(`${id}-v`, { id: `${id}-v`, format: 'urn:x-nmos:format:video', essence_parameters: { frame_width: w, frame_height: h } });
      this.segments.set(id, [`[${T0}:0_${T0 + 5}:0)`, `[${T0 + 95}:0_${T0 + 100}:0)`]);
    }
  }

  sourceOf = (id: string) => `tams+https://gw.test/flows/${id}`;

  /**
   * What Strom's TAMS Output writes for `container: 'mpegts'`, as an import asks for: a multi flow that holds the segments, with a video
   * and an audio member that hold none, all carrying the output's tags.
   */
  write(id: string, tags: string, segs: [string, string] = [`[100:0_105:0)`, `[155:0_160:0)`]) {
    this.writeFlows(id, tags, { channel_range: '0_1' });
    this.segments.set(id, segs);
  }

  /** The `container: 'mp4'` shape: the segments are on the members and the multi flow has none. */
  writeMp4(id: string, tags: string, segs: [string, string] = [`[100:0_105:0)`, `[155:0_160:0)`]) {
    this.writeFlows(id, tags, {});
    this.segments.set(`${id}-v`, segs);
    this.segments.set(`${id}-a`, segs);
  }

  private writeFlows(id: string, tags: string, audioTrack: object) {
    const t = Object.fromEntries(tags.split(',').map((p) => p.trim().split('='))) as Record<string, string>;
    this.flows.set(id, { id, format: 'urn:x-nmos:format:multi', label: 'Import', tags: t, flow_collection: [{ id: `${id}-v`, role: 'video' }, { id: `${id}-a`, role: 'audio', container_mapping: { audio_track: audioTrack } }] });
    this.flows.set(`${id}-v`, { id: `${id}-v`, format: 'urn:x-nmos:format:video', tags: t });
    this.flows.set(`${id}-a`, { id: `${id}-a`, format: 'urn:x-nmos:format:audio', tags: t });
  }

  async get<T>(path: string): Promise<T> {
    const tagged = /^\/flows\?tag\.([^=]+)=(.*)$/.exec(path);
    if (tagged) return [...this.flows.values()].filter((f) => f['tags']?.[decodeURIComponent(tagged[1]!)] === decodeURIComponent(tagged[2]!)) as T;
    const seg = /^\/flows\/([^/]+)\/segments\?limit=1(&reverse_order=true)?$/.exec(path);
    if (seg) {
      const s = this.segments.get(seg[1]!);
      return (s ? [{ timerange: seg[2] ? s[1] : s[0] }] : []) as T;
    }
    const one = /^\/flows\/([^/?]+)$/.exec(path);
    const flow = one ? this.flows.get(decodeURIComponent(one[1]!)) : undefined;
    if (!flow) throw new TamsHttpError(404, path);
    return flow as T;
  }

  async deleteImportedFlow(id: string): Promise<boolean> {
    const f = this.flows.get(id);
    if (!f || !isImported(f)) return false;
    for (const m of (f['flow_collection'] ?? []) as { id: string }[]) { this.flows.delete(m.id); this.deleted.push(m.id); }
    this.flows.delete(id);
    this.deleted.push(id);
    return true;
  }
}
