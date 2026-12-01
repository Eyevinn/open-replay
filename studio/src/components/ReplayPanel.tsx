import { useMemo, useState } from "react";
import { go } from "../app/router";
import {
  formatSpan,
  MAX_NAMED_STREAMS,
  overlapMs,
} from "../lib/productionTags";
import { problemLines, StartRefused, startReplay } from "../lib/replaySetsApi";
import { actions, useData } from "../state/store";
import type { Stream } from "../model";
import { useNow } from "../lib/useNow";

const clock = (d: Date) =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const isSrt = (v: string) => /^srt:\/\/\S+$/i.test(v);

/**
 * The panel beside the Streams list: three separate steps for a replay of the streams ticked there. What it is called and whether it is
 * kept, which cameras it has, and where it goes out. Start replay makes the replay (listed only when Save replay is ticked) and starts it.
 */
export function ReplayPanel({
  streams,
  onRemove,
  onClear,
}: {
  streams: Stream[];
  onRemove: (id: string) => void;
  onClear: () => void;
}) {
  const { outputs } = useData();
  const now = useNow();
  const usable = outputs.filter((o) => isSrt(o.uri.trim()));
  const [name, setName] = useState("");
  const [keep, setKeep] = useState(true);
  const [outputId, setOutputId] = useState("");
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [made, setMade] = useState<{ key: string; id: string } | null>(null);

  const ids = useMemo(() => streams.map((s) => s.id), [streams]);
  const together = overlapMs(streams, now);
  const uri =
    pasted.trim() || outputs.find((o) => o.id === outputId)?.uri.trim() || "";
  const uriOk = isSrt(uri);
  const tooMany = streams.length > MAX_NAMED_STREAMS;
  const noOverlap = streams.length > 1 && together === 0;

  /** The replay for these streams: made once, so a start that was refused can be tried again without making another. */
  const ensureSet = async (): Promise<string> => {
    const key = `${ids.join(",")}|${keep}`;
    if (made?.key === key) return made.id;
    const id = await actions.createSet(
      name.trim() || `Replay ${clock(new Date(now))}`,
      { kind: "endpoints", flowIds: ids },
      keep,
    );
    setMade({ key, id });
    return id;
  };
  const run = async (start: boolean) => {
    setBusy(true);
    setProblems([]);
    try {
      const id = await ensureSet();
      if (!start) return go(`groups/${id}`);
      await startReplay(id, uri);
      go(`replay/${id}`);
    } catch (e) {
      setProblems(
        e instanceof StartRefused
          ? problemLines(e.report)
          : [e instanceof Error ? e.message : String(e)],
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="rpanel" aria-label="Replay">
      <section className="rp-sec">
        <h2>Replay</h2>
        <label className="field">
          <span>Name (optional)</span>
          <input
            type="text"
            value={name}
            placeholder={`Replay ${clock(new Date(now))}`}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={keep}
            onChange={(e) => setKeep(e.target.checked)}
          />{" "}
          Save replay
        </label>
        <p className="muted small">
          {keep
            ? "Kept under Replays, with its marks and clips."
            : "Only for now: not listed under Replays."}
        </p>
      </section>

      <section className="rp-sec">
        <h2>
          Cameras ({streams.length}){" "}
          <button className="link small" onClick={onClear}>
            Clear
          </button>
        </h2>
        <ul className="rp-list">
          {streams.map((s, i) => (
            <li key={s.id}>
              <span className="muted">{i + 1}</span>{" "}
              <span className="strong">{s.label}</span>
              <button
                className="icon-btn"
                aria-label={`Remove ${s.label}`}
                onClick={() => onRemove(s.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        {tooMany ? (
          <p className="error small">
            A replay has at most {MAX_NAMED_STREAMS} cameras.
          </p>
        ) : noOverlap ? (
          <p className="error small">
            These were not recorded at the same time.
          </p>
        ) : streams.length > 1 ? (
          <p className="muted small">
            Footage for all of them together: {formatSpan(together)}
          </p>
        ) : null}
      </section>

      <section className="rp-sec">
        <h2>Output</h2>
        <label className="field">
          <span>Send the program to</span>
          <select
            value={outputId}
            onChange={(e) => setOutputId(e.target.value)}
            disabled={usable.length === 0}
          >
            <option value="">
              {usable.length === 0 ? "No saved outputs" : "Choose an output"}
            </option>
            {usable.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Or an SRT address</span>
          <input
            type="text"
            value={pasted}
            placeholder="srt://host:5030?mode=caller"
            onChange={(e) => setPasted(e.target.value)}
          />
        </label>
        {pasted.trim() !== "" && !uriOk && (
          <p className="error small">An SRT address starts with srt://</p>
        )}
      </section>

      {problems.length > 0 && (
        <div role="alert" className="notice">
          {problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <div className="btn-row">
        <button
          className="primary"
          disabled={busy || tooMany || noOverlap || !uriOk}
          onClick={() => void run(true)}
        >
          {busy ? "Working…" : "Start replay"}
        </button>
        {keep && (
          <button
            disabled={busy || tooMany || noOverlap}
            onClick={() => void run(false)}
          >
            Save without starting
          </button>
        )}
      </div>
    </aside>
  );
}
