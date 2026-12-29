import type { ProviderAdapter, ToolResult, TurnRequest, TurnResult } from "./types.ts";

// A scripted stand-in for a real model, so the loop, approvals and UI can be exercised with no API key.
// It lists the workspace, writes a note with the shell, then reports. "remember ..." saves a memory.
type Entry = { role: "user" | "assistant" | "tool"; text?: string; calls?: any[]; results?: ToolResult[] };

const failedOnce = new Set<string>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function mockAdapter(): ProviderAdapter {
  return {
    userMessage: (text, images): Entry => ({ role: "user", text: images?.length ? `${text}\n[${images.length} image(s) attached]` : text }),
    // Stand-in reviewer: plain read-only commands pass, everything else goes to the user.
    async complete(req) {
      const action = /ACTION:\n([^]*?)\n\n(?:ROUTINE|USER)/.exec(req.prompt)?.[1] ?? req.prompt;
      const askRule = /ASK FIRST RULES:\n([^]*?)\n\n/.exec(req.prompt)?.[1] ?? "";
      const safe = /run a command[^]*?\n(ls|cat|pwd|date|echo [\w ]+$|head|wc)\b/m.test(action) && !/[;&|>]/.test(action.split("\n").slice(1).join("\n"));
      const blocked = askRule.split("\n").some((r) => r.trim() && action.toLowerCase().includes(r.replace(/^- /, "").trim().toLowerCase()));
      return { text: JSON.stringify(safe && !blocked
        ? { decision: "allow", reason: "Read-only command inside the workspace.", warning: null }
        : { decision: "ask", reason: blocked ? "Matches one of your Ask first rules." : "This changes something, so it needs your OK.", warning: /rm |delete/.test(action) ? "irreversible" : null }) };
    },
    // Pictures a step returned are noted in its text; the stand-in looks at nothing.
    toolResults: (results): Entry[] => [{ role: "tool", results: results.map(({ images, ...r }) => (images?.length ? { ...r, content: `${r.content}\n[${images.length} image(s) returned]` } : r)) }],

    async turn(req: TurnRequest): Promise<TurnResult> {
      const history = req.history as Entry[];
      // The app opens each message with the date; the commands below are looked for after it.
      const newest = history[history.length - 1];
      const last = { ...newest, text: newest.text?.replace(/^\[Now: [^\]]*\]\n/, "") };
      const say = async (s: string) => {
        for (const word of s.split(/(?<= )/)) {
          if (req.signal.aborted) throw new Error("aborted");
          req.onText(word);
          await sleep(25);
        }
        return s;
      };

      // "fail once" and "flaky <note>": the model gives an error the first time it is asked, or after a finished step.
      const wanted = history.filter((h) => h.role === "user").pop()?.text ?? "";
      if (last.role === "user" ? /fail once/.test(wanted) : /flaky /.test(wanted)) {
        const key = last.role + wanted;
        if (!failedOnce.has(key)) { failedOnce.add(key); throw new Error("The stand-in model failed, as asked."); }
      }

      // "fail": the call goes wrong. Tried again, it answers.
      const told = history.filter((h) => h.role === "user").pop()?.text ?? "";
      if (last.role === "user" && told.includes("they chose to try again")) {
        const text = await say("Carried on from where it stopped.");
        return { raw: [{ role: "assistant", text }], text, toolCalls: [], stop: "end", usage: { input: 60, output: 10, cached: 0 } };
      }
      if (told.trim().split("\n").pop() === "fail") throw new Error("The model did not answer (scripted).");
      if (last.role === "user") {
        if ((last.text ?? "").includes("handover notes")) {
          const text = await say("Handover: the user likes short reports. Nothing is open.");
          return { raw: [{ role: "assistant", text }], text, toolCalls: [], stop: "end", usage: { input: 50, output: 10, cached: 0 } };
        }
        if ((last.text ?? "").startsWith("[Group chat")) {
          // Group test hooks, read from the newest line of the transcript:
          //   "pass to Name"   -> this Bot mentions @Name
          //   "pingpong Name"  -> mentions @Name; a Bot that is pingponged mentions the sender back
          //   "run <command>"  -> runs a shell command (to test where the approval card appears)
          const latest = (last.text ?? "").split("\n").pop() ?? "";
          const speaker = /^([^:]+):/.exec(latest)?.[1] ?? "User";
          const runCmd = /\brun (.+)$/i.exec(latest);
          if (runCmd) {
            const text = await say("On it. ");
            const calls = [{ id: "g-" + history.length, name: "shell", input: { command: runCmd[1] } }];
            return { raw: [{ role: "assistant", text, calls }], text, toolCalls: calls, stop: "tool_use" };
          }
          const pass = /pass to ([\w-]+)/i.exec(latest);
          const pong = /pingpong (@?[\w-]+)/i.exec(latest);
          const text = await say(
            pass ? `Over to you @${pass[1]}: please help`
              : pong ? `pingpong @${speaker === "User" ? pong[1].replace("@", "") : speaker.replace(/\s+/g, "-")}`
                : "Noted in the group.");
          return { raw: [{ role: "assistant", text }], text, toolCalls: [], stop: "end", usage: { input: 80, output: 10, cached: 0 } };
        }
        // Commands are read from the last line, so labels the app puts in front of a message do not hide them.
        const ask = (last.text ?? "").trim().split("\n").filter((l) => !l.startsWith("[")).pop() ?? "";
        const m = /^(tell|use) /i.test(ask) ? null : /(?:remember|flaky) (.+)/i.exec(ask);
        if (m) {
          const text = await say("I'll save that to memory. ");
          const calls = [{ id: "m1-" + history.length, name: "remember", input: { note: m[1] } }];
          return { raw: [{ role: "assistant", text, calls }], text, toolCalls: calls, stop: "tool_use" };
        }
        // Browser commands for testing: "browse <url>", "click <n>", "type <n> <text>".
        const browse = /^browse (\S+)/i.exec(ask), click = /^click (\d+)/i.exec(ask), type = /^type (\d+) (.+)/i.exec(ask);
        const handoff = /^tell (\S+) (.+)/i.exec(ask), page = /^page (\S+) (.+)/i.exec(ask);
        const one = handoff ? { name: "message_bot", input: { bot: handoff[1], message: handoff[2] } }
          : page ? { name: "page_save", input: { title: page[1], content: "# " + page[1] + "\n\n" + page[2] } }
          : /^run (.+)/i.test(ask) ? { name: "shell", input: { command: /^run (.+)/i.exec(ask)![1] } }
          : browse ? { name: "browser_open", input: { url: browse[1] } }
          : click ? { name: "browser_click", input: { ref: Number(click[1]) } }
          : type ? { name: "browser_type", input: { ref: Number(type[1]), text: type[2], submit: true } }
          : /^back$/i.test(ask) ? { name: "browser_back", input: {} }
          : /^key (\w+)/i.test(ask) ? { name: "browser_key", input: { key: /^key (\w+)/i.exec(ask)![1] } }
          : /^read page$/i.test(ask) ? { name: "browser_read", input: {} }
          : /^look page$/i.test(ask) ? { name: "browser_look", input: {} }
          : /^scroll (down|up|bottom|top)$/i.test(ask) ? { name: "browser_scroll", input: { to: /^scroll (\w+)/i.exec(ask)![1].toLowerCase() } }
          : /^sign in$/i.test(ask) ? { name: "browser_sign_in", input: {} }
          : /^ask (.+)/i.test(ask) ? { name: "ask_user", input: { question: /^ask (.+)/i.exec(ask)![1], options: ["Send it now", "Review first", "Skip this week"] } }
          : /^suggest$/i.test(ask) ? { name: "suggest_routine", input: { name: "Weekly pipeline digest", prompt: "Summarise the week's pipeline and save it as a Page.", schedule: { type: "daily", time: "08:00" }, why: "You ask for this every Monday." } }
          : /^send (\S+)/i.test(ask) ? { name: "send_file", input: { path: /^send (\S+)/i.exec(ask)![1], note: "The file you asked for." } }
          : /^write (\S+) (.+)/i.test(ask) ? { name: "write_file", input: { path: /^write (\S+) (.+)/i.exec(ask)![1], content: /^write (\S+) (.+)/i.exec(ask)![2] } }
          : /^use ((?:phone_\w+|send_voice_memo|create_image|view_image|create_watch|create_routine|list_routines|update_routine|page_save|web_search|remember|forget)) ?(.*)/i.test(ask) ? { name: /^use ((?:phone_\w+|send_voice_memo|create_image|view_image|create_watch|create_routine|list_routines|update_routine|page_save|web_search|remember|forget))/i.exec(ask)![1], input: JSON.parse(/^use (?:phone_\w+|send_voice_memo|create_image|view_image|create_watch|create_routine|list_routines|update_routine|page_save|web_search|remember|forget) ?(.*)/i.exec(ask)![1] || "{}") }
          : /^card (.+)/i.test(ask) ? { name: "connector_card", input: { app: /^card (.+)/i.exec(ask)![1] } }
          : /^connectors$/i.test(ask) ? { name: "connector_list_tools", input: {} }
          : /^tools (.+)/i.test(ask) ? { name: "connector_list_tools", input: { connector: /^tools (.+)/i.exec(ask)![1] } }
          : /^call (\S+) (\S+) ?(.*)/i.test(ask) ? (() => {
              const m = /^call (\S+) (\S+) ?(.*)/i.exec(ask)!;
              return { name: "connector_call", input: { connector: m[1], tool: m[2], arguments: m[3] ? JSON.parse(m[3]) : {} } };
            })() : null;
        if (one) {
          const text = await say("On it. ");
          const calls = [{ id: "b-" + history.length, ...one }];
          return { raw: [{ role: "assistant", text, calls }], text, toolCalls: calls, stop: "tool_use" };
        }
        req.onThinking("Mock model: look at the workspace, then write a note with the shell.");
        const text = await say("I'm the mock model. I'll look at the workspace and write a note. ");
        const calls = [
          { id: "c1-" + history.length, name: "list_dir", input: { path: "." } },
          { id: "c2-" + history.length, name: "shell", input: { command: `echo "note written $(date)" >> mock-note.txt && cat mock-note.txt` } },
        ];
        return { raw: [{ role: "assistant", text, calls }], text, toolCalls: calls, stop: "tool_use" };
      }

      const results = last.results ?? [];
      // After "browse <address>": name the page, so the link card under the answer can be tried.
      const opened = /^browse (https?:\/\/\S+)/i.exec(history.map((h) => (h.role === "user" ? (h.text ?? "") : "")).filter(Boolean).pop()?.trim().split("\n").pop() ?? "")?.[1] ?? "";
      const failed = results.filter((r) => r.isError).length;
      const text = await say(
        failed
          ? `Done, but ${failed} of ${results.length} steps did not run. Nothing else was changed.`
          : `Done. ${results.length} step${results.length === 1 ? "" : "s"} ran without errors.` + (opened ? ` The page is ${opened}` : ""),
      );
      return { raw: [{ role: "assistant", text }], text, toolCalls: [], stop: "end", usage: { input: 120, output: 30, cached: 0 } };
    },
  };
}
