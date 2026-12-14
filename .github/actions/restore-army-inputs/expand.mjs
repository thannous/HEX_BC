// Restore the rest of a public checkout during independent cache downloads.
// The initial actions/checkout acquired the exact Git tree and its parents.
// Only a complete, unchanged working copy may reach selection or execution.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

export function publicGit({ PATH }) {
  // A new child environment. In particular no actions/cache runtime token.
  const env = { PATH, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  return async (...args) => {
    const { stdout } = await execute("git", ["-c", "credential.helper=", "-c", "http.extraHeader=",
      "-c", "core.hooksPath=/dev/null", ...args], { env, encoding: "utf8", timeout: 25_000, maxBuffer: 8 * 1024 * 1024 });
    return stdout.toString();
  };
}

export async function expand(env, git = publicGit(env)) {
  const { GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, INPUT_DEPTH: depth } = env;
  if (env.GITHUB_EVENT_NAME !== "pull_request" || env.GITHUB_SERVER_URL !== "https://github.com" ||
      !/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/u.test(repo) || !/^[a-f0-9]{40}$/u.test(sha) || !["1", "2"].includes(depth)) return false;
  const remote = (await git("remote", "get-url", "origin")).trim();
  if (!["https://github.com/" + repo, "https://github.com/" + repo + ".git"].includes(remote)) return false;
  const revision = async () => (await git("rev-parse", "HEAD")).trim();
  if (await revision() !== sha || (await git("config", "--bool", "core.sparseCheckout")).trim() !== "true") return false;
  // Refetch the single revision instead of enumerating thousands of missing
  // objects. Do not update the merge ref or write FETCH_HEAD.
  await git("-c", "protocol.version=2", "fetch", "--no-filter", "--refetch", "--no-tags",
    "--no-write-fetch-head", "--no-recurse-submodules", "--depth=" + depth, "origin", sha);
  await git("sparse-checkout", "disable");
  const files = (await git("ls-files", "-t", "-z")).split("\0").filter(Boolean);
  return files.length > 0 && files.every(row => row.startsWith("H ")) &&
    (await git("status", "--porcelain", "--untracked-files=no")) === "" && await revision() === sha;
}
