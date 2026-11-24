import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { WORKSPACE } from "./db.ts";

const WS = fs.realpathSync(WORKSPACE);
fs.mkdirSync(path.join(WS, ".tmp"), { recursive: true });
if (WS.includes('"')) throw new Error("workspace path must not contain a double quote");

// macOS sandbox profile: deny by default, read system paths, read/write only the workspace.
// The user's home folder (keys, ssh, browser data), the app source and the database are not readable.
// With network on, this Mac itself stays unreachable (this app's own server, the browser proxy, any other
// local service): otherwise a Bot could call the app and approve its own requests.
function profile(network: boolean) {
  return `(version 1)
(deny default)
(allow process-fork)
(allow process-exec)
(allow signal (target same-sandbox))
(allow sysctl-read)
; Only the system services ordinary command-line tools need (name lookups, DNS, TLS trust, logging).
; Everything else is denied: clipboard, keychain, launching apps, AppleScript, the window server.
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.system.notification_center")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.logd")
  (global-name "com.apple.diagnosticd")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.networkd")
  (global-name "com.apple.trustd")
  (global-name "com.apple.TrustEvaluationAgent")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.cfprefsd.daemon")
  (global-name "com.apple.cfprefsd.agent"))
(allow ipc-posix-shm)
(allow file-read-metadata)
(allow file-read*
  (subpath "/usr") (subpath "/bin") (subpath "/sbin") (subpath "/System") (subpath "/Library")
  (subpath "/opt") (subpath "/private/etc") (subpath "/private/var/db") (subpath "/private/var/select")
  (subpath "/dev") (subpath "/Applications/Xcode.app")
  (literal "/") (literal "/private") (literal "/private/tmp") (literal "/tmp") (literal "/etc") (literal "/var")
  (subpath "${WS}"))
(deny file-read* (subpath "/Library/Keychains") (subpath "/private/var/db/SystemKey") (subpath "/Library/Application Support"))
(allow file-write* (subpath "${WS}") (literal "/dev/null") (literal "/dev/tty") (subpath "/dev/fd"))
(allow file-ioctl (subpath "/dev"))
${network ? `(allow network*)
(deny network-outbound (remote ip "localhost:*"))
(deny network-bind (local ip "*:*"))
(deny network-inbound)` : ""}
`;
}

const MAX_OUTPUT = 30_000;

export function runSandboxed(
  command: string,
  opts: { network: boolean; timeoutMs?: number; signal?: AbortSignal },
): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/sandbox-exec", ["-p", profile(opts.network), "/bin/zsh", "-f", "-c", command], {
      cwd: WS,
      detached: true, // own process group, so a timeout kills everything the command started
      env: {
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: WS, TMPDIR: path.join(WS, ".tmp"), LANG: "en_US.UTF-8", TERM: "dumb",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    const add = (b: Buffer) => { if (output.length < MAX_OUTPUT) output += b.toString("utf8"); };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const kill = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
    const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs ?? 120_000);
    opts.signal?.addEventListener("abort", kill, { once: true });
    const done = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", kill);
      if (output.length >= MAX_OUTPUT) output = output.slice(0, MAX_OUTPUT) + "\n[output truncated]";
      resolve({ code, output, timedOut });
    };
    child.on("error", (e) => { output += String(e); done(null); });
    child.on("close", done);
  });
}

// File tools run in the server process, outside the sandbox, so confine every path by hand:
// resolve it, then follow symlinks on the deepest existing parent and check it is still inside.
export function resolveInWorkspace(p: string): string {
  const target = path.resolve(WS, p || ".");
  let probe = target;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const real = fs.realpathSync(probe);
  const rel = path.relative(WS, real);
  const relTarget = path.relative(WS, target);
  for (const r of [rel, relTarget]) {
    if (r === ".." || r.startsWith(".." + path.sep) || path.isAbsolute(r)) {
      throw new Error("path is outside the workspace");
    }
  }
  return path.join(real, path.relative(probe, target));
}
export const workspaceRoot = WS;
