import { spawnSync } from "node:child_process";
import { parseDevArguments } from "./dev-supabase-env.mjs";
import { parseServeArguments } from "./serve-local.mjs";

export function localCommands(mode, args) {
  const port = args.some((arg) => /^(?:--port(?:=|$)|-p)/u.test(arg)) ? [] : ["--port", "3001"];
  const options = [...port, ...args];
  if (mode === "production") parseServeArguments(options);
  else if (mode === "dev") parseDevArguments(options);
  else throw new Error("Expected dev or production");
  return [
    ["run", "supabase:local", "--", "start"],
    mode === "dev" ? ["run", "dev:chatgpt", "--", "--supabase=local", ...options] : ["run", "serve:local", "--", ...options],
  ];
}

if (import.meta.main) {
  for (const command of localCommands(process.argv[2], process.argv.slice(3))) {
    const result = spawnSync("npm", command, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
}
