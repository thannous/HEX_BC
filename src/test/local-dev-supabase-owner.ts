import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const registryIdPattern = /^[a-f0-9]{64}$/;
export const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
export const entry = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false });

export interface Login { email: string; password: string; }
export const devRoles = ["engineer", "director", "viewer"] as const;
export type DevRole = (typeof devRoles)[number];
export type AdminLogin = Login & { profiles?: Record<DevRole, Login> };

export interface OwnerRecord {
  projectId: string;
  ports: Record<number, number>;
  configHash: string;
  registryId?: string;
  pendingRegistryId?: string;
  applied?: Record<string, string>;
}

export function privateDirectory(directory: string) {
  const stat = entry(directory);
  if (!stat?.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new Error(`Expected an owned directory with mode 0700 at ${directory}.`);
  }
}

export function readFile(file: string, privateFile = false) {
  const stat = entry(file);
  if (!stat?.isFile() || (privateFile && (stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600))) {
    throw new Error(`Expected a regular${privateFile ? ", owned, mode-0600" : ""} file at ${file}.`);
  }
  return fs.readFileSync(file, "utf8");
}

export function readPrivateJson<T>(file: string): T {
  try {
    return JSON.parse(readFile(file, true)) as T;
  } catch {
    throw new Error(`Expected valid JSON in an owned mode-0600 file at ${file}.`);
  }
}

function isLogin(value: Login | undefined): value is Login {
  return Boolean(value && typeof value.email === "string" && value.email && typeof value.password === "string" && value.password);
}

export function readDevLogins(file: string): AdminLogin {
  const login = readPrivateJson<AdminLogin>(file);
  if (!isLogin(login) || (login.profiles !== undefined && !devRoles.every((role) => isLogin(login.profiles?.[role])))) {
    throw new Error("Invalid private login file.");
  }
  return login;
}

export function readOwner(file: string): OwnerRecord {
  const owner = readPrivateJson<OwnerRecord>(file);
  if (!owner || !/^mergeone-dev-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.projectId) ||
    !/^[a-f0-9]{64}$/.test(owner.configHash) ||
    !owner.ports || !Object.hasOwn(owner.ports, 54321) ||
    Object.values(owner.ports).some((port) => !Number.isInteger(port) || port < 1024 || port > 65535) ||
    [owner.registryId, owner.pendingRegistryId].some((id) => id !== undefined && !registryIdPattern.test(id))) {
    throw new Error("Cannot establish the persistent Supabase stack identity from its owner record.");
  }
  return owner;
}

export function localDevStackDirectory(home: string) {
  return path.join(home, ".supabase", "mergeone-dev");
}

/**
 * The native registry id the pinned CLI gives a stack: sha256 over its
 * canonical project root, branch context and stack name, each prefixed by its
 * UTF-8 byte length as a 4-byte big-endian integer. A workdir outside any Git
 * repository, started without a stack name, has the defaults below.
 */
export function nativeStackRegistryId(projectRoot: string, branchContext = "ordinary-workspace", stackName = "default") {
  const digest = createHash("sha256");
  for (const field of [projectRoot, branchContext, stackName]) {
    const bytes = Buffer.from(field, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    digest.update(length).update(bytes);
  }
  return digest.digest("hex");
}

export type RegistryShell = { shell: true; directories: string[] } | { shell: false; found: string };

/**
 * Whether a native registry entry is the shell its stack's `stack destroy`
 * leaves. The pinned CLI (3.0) removes the entry's state.json, owner files and
 * logs and empties its data/, but keeps the entry and data/ directories. Once
 * a stack host is ready, it forks an orphan sweep that prunes such shells of
 * other stacks (data/ alone, empty, ten minutes old): a shell goes when some
 * other stack next starts. A shell holds directories only: they are returned
 * deepest first (none once the entry is gone). Anything else is named
 * relative to the entry: a file, a symbolic link (never followed) or a path
 * that cannot be read.
 */
export function inspectRegistryShell(directory: string): RegistryShell {
  const directories: string[] = [];
  const pending = [""];
  while (pending.length) {
    const relative = pending.pop()!;
    const target = path.join(directory, relative);
    let names: string[];
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) return { shell: false, found: relative ? `holds the symbolic link ${relative}` : "the entry is a symbolic link" };
      if (!stat.isDirectory()) return { shell: false, found: relative ? `holds ${relative}` : "the entry is not a directory" };
      names = fs.readdirSync(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue; // removed meanwhile
      return { shell: false, found: `${relative || "the entry"} unreadable (${code ?? "unknown error"})` };
    }
    directories.push(target);
    for (const name of names.sort()) pending.push(path.join(relative, name));
  }
  // Every directory follows its parent: reversed, children come first.
  return { shell: true, directories: directories.reverse() };
}

/**
 * Removes a registry shell (`inspectRegistryShell`) one empty directory at a
 * time, never recursively. Returns null once it is gone, or what it holds
 * that is not an empty directory: something written meanwhile then stays.
 */
export function removeRegistryShell(directory: string): string | null {
  const shell = inspectRegistryShell(directory);
  if (!shell.shell) return shell.found;
  for (const target of shell.directories) {
    try { fs.rmdirSync(target); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") continue;
      const now = inspectRegistryShell(directory);
      return now.shell ? `${path.relative(directory, target) || "the entry"} not removed (${code ?? "unknown error"})` : now.found;
    }
  }
  return null;
}

/** The private development project lies outside any Git repository and uses the default stack. */
export const localDevStackRegistryId = (project: string) => nativeStackRegistryId(project);

/** Only a verified native host of the one private development project is exempt. */
export function isLocalDevStackHost(project: string, registryId: string, home: string) {
  try {
    const base = localDevStackDirectory(fs.realpathSync(home));
    const active = path.join(base, "active");
    if (path.dirname(project) !== active || fs.realpathSync(base) !== base) return false;
    privateDirectory(base);
    privateDirectory(active);
    const owner = readOwner(path.join(active, "owner.json"));
    if (project !== path.join(active, owner.projectId) || registryId !== (owner.registryId ?? owner.pendingRegistryId)) return false;
    privateDirectory(project);
    const supabase = path.join(project, "supabase");
    privateDirectory(supabase);
    return sha256(readFile(path.join(supabase, "config.toml"), true)) === owner.configHash;
  } catch {
    // Missing or unreadable ownership evidence leaves the host counted.
    return false;
  }
}
