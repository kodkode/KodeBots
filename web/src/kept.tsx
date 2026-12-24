import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { sure } from "./ask-box.tsx";
import { Icon, Loading, fileSize, timeLabel } from "./ui.tsx";

// What a file held before a Bot changed or deleted it, and putting that back (server/kept.ts).

type Change = { id: string; path: string; what: "changed" | "deleted" };
type Kept = Change & { ts: number; bot_id: string; size: number };
const putBack = (ids: string[]): Promise<{ back: string[]; problems: string[] }> => api("POST", "/api/files/kept/restore", { ids });

/** Under a step in a chat: the files it deleted or changed, with one button that takes that back. */
export function FilesTouched({ did, onlyLost, onError }: { did: { touched: Change[]; lost: number }; onlyLost?: boolean; onError: (m: string) => void }) {
  const [state, setState] = useState<"" | "busy" | "back">("");
  const gone = did.touched.filter((f) => f.what === "deleted"), changed = onlyLost ? [] : did.touched.filter((f) => f.what === "changed");
  const all = [...gone, ...changed];
  if (!all.length) return null;
  const say = (verb: string, files: Change[], n: number) => n === 0 ? null
    : <span title={files.map((f) => f.path).join("\n")}>{verb} <bdi>{files[0].path.split("/").pop()}</bdi>{n > 1 && ` and ${n - 1} more`}</span>;
  const undo = () => {
    setState("busy");
    putBack(all.map((f) => f.id)).then((r) => { setState("back"); if (r.problems.length) onError(r.problems[0]); }, (e) => { setState(""); onError(e.message); });
  };
  return (
    <div className="touched" role="status">
      <Icon name="clock" size={13} />
      {state === "back" ? <span>Put back as {all.length === 1 ? "it was" : "they were"} before this step.</span> : <>
        {say("Deleted", gone, Math.max(did.lost, gone.length))}{gone.length > 0 && changed.length > 0 && " · "}{say("Changed", changed, changed.length)}
        <button className="link" disabled={state === "busy"} onClick={undo}>{all.length === 1 ? "Put it back" : `Put ${all.length} back`}</button></>}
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
