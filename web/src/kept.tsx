import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { sure } from "./ask-box.tsx";
import { Icon, Loading, fileSize, timeLabel } from "./ui.tsx";

// What a file held before a Bot changed or deleted it, and putting that back (server/kept.ts).

type Change = { id: string; path: string; what: "changed" | "deleted" };
type Kept = Change & { ts: number; bot_id: string; size: number };
const putBack = (ids: string[], step?: string): Promise<{ back: string[]; problems: string[] }> => api("POST", "/api/files/kept/restore", { ids, step });

/** Under a step in a chat: the files it deleted or changed, with one button that takes that back. */
export function FilesTouched({ step, did, onlyLost, onError }: { step: string; did: { touched: Change[]; lost: number; /** the files that have been put back since */ back?: string[] }; onlyLost?: boolean; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  const gone = did.touched.filter((f) => f.what === "deleted"), changed = onlyLost ? [] : did.touched.filter((f) => f.what === "changed");
  if (!gone.length && !changed.length) return null;
  const all = [...gone, ...changed], left = (files: Change[]) => files.filter((f) => !did.back?.includes(f.id)), rest = left(all);
  const say = (verb: string, files: Change[], n: number) => n === 0 ? null
    : <span title={files.map((f) => f.path).join("\n")}>{verb} <bdi>{files[0].path.split("/").pop()}</bdi>{n > 1 && ` and ${n - 1} more`}</span>;
  const undo = () => {
    setBusy(true); // the step itself is told, so no other window, and not this one tomorrow, offers it again
    putBack(rest.map((f) => f.id), step).then((r) => { if (r.problems.length) onError(r.problems[0]); }, (e) => onError(e.message)).finally(() => setBusy(false));
  };
  return (
    <div className="touched">
      <Icon name="clock" size={13} />
      <div role="status">{!rest.length ? <span>Put back as {all.length === 1 ? "it was" : "they were"} before this step.</span> : <>
        {say("Deleted", left(gone), left(gone).length + Math.max(0, did.lost - gone.length))}{left(gone).length > 0 && left(changed).length > 0 && " · "}{say("Changed", left(changed), left(changed).length)}
        <button className="link" disabled={busy} onClick={undo}>{rest.length === 1 ? "Put it back" : `Put ${rest.length} back`}</button></>}</div>
    </div>
  );
}

/** In the computer panel: every version kept, or those of one file, newest first. */
export function KeptFiles({ path, bots, onBack, onError }: { path?: string; bots: { id: string; name: string }[]; onBack: () => void; onError: (m: string) => void }) {
  const [list, setList] = useState<Kept[] | null>(null);
  const [shown, setShown] = useState<{ of: Kept; content: string; binary: boolean; truncated: boolean } | null>(null);
  const [busy, setBusy] = useState(false), [said, setSaid] = useState("");
  const load = () => api("GET", "/api/files/kept" + (path ? `?path=${encodeURIComponent(path)}` : "")).then((r) => setList(r.files), (e) => { setList([]); onError(e.message); });
  useEffect(() => { void load(); }, [path]);
  const run = (work: Promise<unknown>) => { setBusy(true); work.catch((e: any) => onError(e.message)).finally(() => setBusy(false)); };
  const back = (k: Kept) => run(putBack([k.id]).then(async () => { setShown(null); setSaid(`${k.path} is back as it was.`); await load(); }));
  const about = (k: Kept, day = true) => {
    const who = k.bot_id === "you" ? "you" : bots.find((b) => b.id === k.bot_id)?.name.trim();
    return `${k.what === "deleted" ? "Deleted" : "Changed"}${who ? ` by ${who}` : ""}${day ? ` · ${timeLabel(k.ts)}` : ""} · ${fileSize(k.size)}`;
  };
  if (shown) return (
    <div>
      <div className="row between"><button className="link" autoFocus onClick={() => setShown(null)}>← Earlier versions</button>
        <button className="primary" disabled={busy} onClick={() => back(shown.of)}>Put this back</button></div>
      <p className="muted small"><bdi>{shown.of.path}</bdi>, as it was before this: {about(shown.of).replace(/^./, (c) => c.toLowerCase())}.</p>
      {shown.binary ? <p className="muted small">This file is not text, so it cannot be shown here.</p> : <pre className="filebody">{shown.content || "(empty)"}</pre>}
      {shown.truncated && !shown.binary && <p className="muted small">Showing the first 100 KB.</p>}
    </div>
  );
  return (
    <div>
      <button className="link kept-link" autoFocus onClick={onBack}>← Files</button>
      <p className="muted small">{path ? <>What <bdi>{path}</bdi> held before each change.</> : "What files held before a Bot changed or deleted them."} Kept for 30 days on this Mac, where no Bot can read it. Files over 100 MB are not kept.</p>
      {said && <p className="small" role="status">{said}</p>}
      {!list ? <Loading /> : list.length === 0 ? <p className="muted small">{path ? "No earlier versions of this file." : "Nothing yet."}</p> : <>
        <div className="files kept-files">
          {list.map((k) => (
            <div className="kept-file" key={k.id}>
              <button className="kept-name" disabled={busy} title="Look at it" onClick={() => run(api("GET", `/api/files/kept/${k.id}`).then((r) => setShown({ of: k, ...r })))}>
                <bdi>{path ? timeLabel(k.ts) : k.path}</bdi><span className="muted small">{about(k, !path)}</span></button>
              <button className="pill" disabled={busy} aria-label={`Put back ${k.path}, ${about(k)}`} onClick={() => back(k)}>Put back</button>
            </div>
          ))}
        </div>
        {!path && <button className="link muted" disabled={busy} onClick={async () => {
          if (await sure("Delete every earlier version?", { text: "The files themselves stay as they are now. What they held before is gone for good.", yes: "Delete", danger: true })) run(api("DELETE", "/api/files/kept").then(load));
        }}>Delete these for good</button>}
      </>}
    </div>
  );
}
