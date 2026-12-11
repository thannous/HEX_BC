import { spawnSync } from "node:child_process";
import { parseDevArguments } from "./dev-supabase-env.mjs";
import { parseServeArguments } from "./serve-local.mjs";

export function localCommands(mode, args) {
  if (mode === "dev") {
    const { forwarded } = parseDevArguments(args);
    const info = forwarded.find((arg) => ["--help", "-h", "--version", "-v"].includes(arg));
    if (info) return [["run", "dev:chatgpt", "--", info]];
  } else if (mode === "production") {
    if (args.some((arg) => ["--help", "-h"].includes(arg))) return [];
  } else throw new Error("Expected dev or production");
  const port = args.some((arg) => /^(?:--port(?:=|$)|-p)/u.test(arg)) ? [] : ["--port", "3001"];
  const options = [...port, ...args];
  if (mode === "production") parseServeArguments(options);
  return [
    ["run", "supabase:local", "--", "start"],
    mode === "dev" ? ["run", "dev:chatgpt", "--", "--supabase=local", ...options] : ["run", "serve:local", "--", ...options],
  ];
}

if (import.meta.main) {
  const commands = localCommands(process.argv[2], process.argv.slice(3));
  if (!commands.length) console.log("npm run local:production -- [--port 3001] [--origin https://<host>[:<port>]] [--quick-login] [--skip-build]");
  for (const command of commands) {
    const result = spawnSync("npm", command, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
