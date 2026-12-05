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
