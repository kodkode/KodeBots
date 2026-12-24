import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { Icon, imageUrl, isImageName } from "./ui.tsx";
import type { Item } from "./api.ts";

// What the message box of a Bot's chat and of a group chat share.

/** True while files are being dragged over this chat; dropping them attaches them. */
export function useDropFiles(input: RefObject<HTMLElement | null>, addFiles: (list: File[]) => Promise<void>): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const main = input.current?.closest("main");
    if (!main) return;
    // "Left" is told for every piece of the page the drag passes, so the end is noticed by the drag going quiet.
    let quiet: number | undefined;
    const end = () => { clearTimeout(quiet); setOver(false); };
    const onOver = (e: DragEvent) => { if (!e.dataTransfer?.types.includes("Files")) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setOver(true); clearTimeout(quiet); quiet = window.setTimeout(end, 400); };
    const onDrop = (e: DragEvent) => { end(); if (e.dataTransfer?.files.length) { e.preventDefault(); void addFiles([...e.dataTransfer.files]); } };
    main.addEventListener("dragover", onOver); main.addEventListener("drop", onDrop);
    return () => { clearTimeout(quiet); main.removeEventListener("dragover", onOver); main.removeEventListener("drop", onDrop); };
  }, [addFiles, input]);
  return over;
}

/** The files going with the message being written: pictures as pictures, the rest by name. */
export function AttachStrip({ files, uploading, onRemove }: { files: { path: string; name: string }[]; uploading: number; onRemove: (f: { path: string }) => void }) {
  if (!files.length && !uploading) return null;
  return (
    <div className="attached">
      {files.map((f) => (
        <span className={"attached-one" + (isImageName(f.path) ? " pic" : "")} key={f.path} title={f.name}>
          {isImageName(f.path) ? <img src={imageUrl(f.path)} alt={f.name} /> : <><Icon name="file" size={15} /><span className="attached-name">{f.name}</span></>}
          <button className="attached-x" onClick={() => onRemove(f)} aria-label={`Remove ${f.name}`}><Icon name="x" size={11} /></button>
        </span>
      ))}
      {uploading > 0 && <span className="attached-one loading" role="status">Uploading{uploading > 1 ? ` ${uploading} files` : ""}…</span>}
    </div>
  );
}

/** "Go to the latest message", shown once you have scrolled well away from it, with a mark when something new came. */
export type Jump = { away: boolean; fresh: boolean; moved: (el: HTMLElement) => void; go: () => void };
export function useJump(scroller: RefObject<HTMLDivElement | null>, stick: MutableRefObject<boolean>, items: Item[]): Jump {
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const newest = items[items.length - 1]?.id, before = useRef(newest);
  useEffect(() => { if (before.current && newest !== before.current && !stick.current) setFresh(true); before.current = newest; }, [newest, stick]);
  const moved = useCallback((el: HTMLElement) => {
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    stick.current = left < 80;
    setAway(left > 320);
    if (left < 80) setFresh(false);
  }, [stick]);
  const go = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    // A long way down is a jump, not a ride past everything in between.
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    el.scrollTo({ top: el.scrollHeight, behavior: left < 4000 && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "auto" });
    setFresh(false);
  }, [scroller]);
  return { away, fresh, moved, go };
}
export function JumpDown({ jump }: { jump: Jump }) {
  if (!jump.away) return null;
  return <div className="jump"><button className={jump.fresh ? "fresh" : ""} onClick={jump.go} aria-label={jump.fresh ? "New message below. Go to it" : "Go to the latest message"} title="Go to the latest message"><Icon name="down" size={17} />{jump.fresh && <span>New message</span>}</button></div>;
}
