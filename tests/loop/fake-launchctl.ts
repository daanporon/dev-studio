// fake-launchctl.ts <dir> <launchctl args…> — launchctl and launchd of a made-up Mac, for loop-launchd.test.ts. A
// loaded job is <dir>/<label>.job, and a supervisor process runs its program as launchd does: in a session and an
// environment of its own (SESSION=launchd), at load and again after a non-zero exit where the plist asks for that, else
// at a kickstart. <dir>/desktop: somebody is logged in on the desktop. <dir>/refuse: the verb that fails. <dir>/calls:
// every call.
import { appendFileSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, verb, ...args] = process.argv.slice(2) as [string, string, ...string[]];
const at = (name: string): string => join(dir, name);
const read = (f: string): string => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const xml = (s: string): string => s.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const label = (args[0] ?? "").split("/")[2] ?? "";
const fail = (rc: number, why: string): never => { console.error(why); process.exit(rc); };

if (verb === "_supervise") {
  const [name, plist] = args as [string, string], job = at(`${name}.job`), text = read(plist);
  const strings = (s: string): string[] => [...s.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => xml(m[1]!));
  const program = strings(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)![1]!);
  const env = Object.fromEntries([.../<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)![1]!
    .matchAll(/<key>([^<]*)<\/key><string>([^<]*)<\/string>/g)].map((m) => [m[1]!, xml(m[2]!)]));
  const log = openSync(xml(/<key>StandardOutPath<\/key><string>([^<]*)</.exec(text)![1]!), "a");
  const mine = (): boolean => read(job) === String(process.pid);
  const kicked = async (): Promise<void> => { while (mine() && !existsSync(at(`${name}.kick`))) await Bun.sleep(50); };
  const again = /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>\s*<\/dict>/.test(text);
  writeFileSync(job, String(process.pid));
  if (!/<key>RunAtLoad<\/key>\s*<true\/>/.test(text)) await kicked();
  while (mine()) {
    const p = Bun.spawn(program, { env: { HOME: process.env.HOME!, SESSION: "launchd", ...env }, stdin: "ignore", stdout: log, stderr: log, detached: true });
    writeFileSync(at(`${name}.pid`), String(p.pid));
    rmSync(at(`${name}.kick`), { force: true });
    let ended: number | null = null, killed = false;
    void p.exited.then((rc) => { ended = rc; });
    while (ended === null) { if (!killed && !mine()) { killed = true; p.kill("SIGTERM"); } await Bun.sleep(50); }
    rmSync(at(`${name}.pid`), { force: true });
    if (ended !== 0 && again) await Bun.sleep(300);
    else await kicked();
  }
  process.exit(0);
}

appendFileSync(at("calls"), `${[verb, ...args].join(" ")}\n`);
const domain = `gui/${process.getuid!()}`, desktop = existsSync(at("desktop"));
if (verb === "managername") { console.log(desktop ? "Aqua" : "Background"); process.exit(0); }
if (!(args[0] ?? "").startsWith(domain) || !desktop) fail(125, "Domain does not support specified action");
if (read(at("refuse")) === verb) fail(5, `${verb} failed: 5: Input/output error`);
const loaded = existsSync(at(`${label}.job`));
if (verb === "bootstrap") {
  const name = /<key>Label<\/key><string>([^<]*)</.exec(read(args[1]!))?.[1] ?? fail(5, "Bootstrap failed: 5: Input/output error");
  if (existsSync(at(`${name}.job`))) fail(5, "Bootstrap failed: 5: Input/output error");
  writeFileSync(at(`${name}.job`), "");
  Bun.spawn([process.execPath, import.meta.path, dir, "_supervise", name, args[1]!], { stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true }).unref();
} else if (label === "") {
  if (verb !== "print") fail(64, "Unrecognized target specifier");
} else if (!loaded) fail(113, `Could not find service "${label}" in domain for user gui`);
else if (verb === "print") {
  const pid = read(at(`${label}.pid`));
  console.log(`${args[0]} = {\n\tstate = ${pid ? "running" : "not running"}\n${pid ? `\tpid = ${pid}\n` : ""}}`);
} else if (verb === "kickstart") { if (!existsSync(at(`${label}.pid`))) writeFileSync(at(`${label}.kick`), ""); }
else if (verb === "bootout") rmSync(at(`${label}.job`));
else fail(64, `Unrecognized subcommand: ${verb}`);
process.exit(0);
