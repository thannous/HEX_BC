import { hash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { format, isDeepStrictEqual } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

import { installTrustRootReuse } from "./audit-signature-trust.mjs";

const loadNpmVerifier = createRequire(import.meta.url);

// The adapter only knows the call contract of the verifier bundled in npm
// 11.20.0. Other implementations run in the npm process as usual.
const VERIFIED_NPM_SOURCE = "7c39ad2ca991d5edf6ddcd9623aea1ff1820007484e6e0bc6a422330df278b6c";

function verifierSource(npmCli) {
  try {
    const source = resolve(dirname(realpathSync(npmCli)), "../lib/utils/verify-signatures.js");
    return hash("sha256", readFileSync(source)) === VERIFIED_NPM_SOURCE ? source : null;
  } catch {
    return null;
  }
}

function startWorker(source, maxSockets) {
  const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { source } });
  const pending = new Map();
  let available = true;
  let nextId = 0;
  function fail(error) {
    available = false;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
  }
  worker.on("error", fail);
  worker.on("exit", (code) => fail(new Error(`npm signature audit worker exited (${code})`)));
  worker.on("message", ({ id, result, error, log, time }) => {
    if (log) {
      process.emit("log", ...log);
      return;
    }
    if (time) {
      process.emit("time", ...time);
      return;
    }
    const job = pending.get(id);
    pending.delete(id);
    if (pending.size === 0) worker.unref();
    if (!job) return;
    if (error) job.reject(Object.assign(new Error(error.message), error));
    else job.resolve(result);
  });
  worker.unref();
  return {
    maxSockets,
    stop: () => worker.terminate(),
    get load() { return available ? pending.size : Infinity; },
    verify(input) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        worker.ref();
        try {
          worker.postMessage({ id, ...input });
        } catch (error) {
          pending.delete(id);
          if (pending.size === 0) worker.unref();
          reject(error);
        }
      });
    },
  };
}

function parallelize(source, workerCount) {
  const VerifySignatures = loadNpmVerifier(source);
  const stockVerify = VerifySignatures.prototype.verifySignatures;
  const transferableOptions = new WeakMap();
  let workers;
  // npm still selects the installed packages, refreshes the trust metadata,
  // holds its existing concurrency limit and decides which findings fail.
  VerifySignatures.prototype.verifySignatures = async function (name, version, registry) {
    const flatOptions = this.npm.flatOptions;
    if (!transferableOptions.has(flatOptions)) {
      // npm's search parser adds a separate options object that pacote
      // does not read. All options used by verification must clone exactly.
      const options = { ...flatOptions };
      delete options.search;
      let snapshot = null;
      try {
        const clone = structuredClone(options);
        if (isDeepStrictEqual(options, clone)) snapshot = clone;
      } catch {
        // npm can still verify in the original process with custom options.
      }
      transferableOptions.set(flatOptions, snapshot);
    }
    const options = transferableOptions.get(flatOptions);
    if (!options || !Number.isSafeInteger(options.maxSockets) || options.maxSockets < 3) {
      return stockVerify.call(this, name, version, registry);
    }
    if (!workers) {
      workers = [];
      // Each thread has its own HTTP agent. Reserve a connection for the
      // npm parent, which can run its update check outside CI.
      const slots = options.maxSockets - 1;
      const count = Math.min(workerCount, slots);
      try {
        for (let index = 0; index < count; index += 1) {
          workers.push(startWorker(source, Math.floor(slots / count) + Number(index < slots % count)));
        }
      } catch {
        for (const worker of workers) void worker.stop();
        workers = [];
      }
    }
    const worker = workers.reduce((best, candidate) => !best || candidate.load < best.load ? candidate : best, null);
    if (!worker || worker.load === Infinity) return stockVerify.call(this, name, version, registry);
    const registryConfig = this.buildRegistryConfig(registry);
    return worker.verify({ name, version, registry, options: { ...options, maxSockets: worker.maxSockets }, registryConfig });
  };
}

if (isMainThread) {
  const workerCount = Math.min(4, availableParallelism());
  if (workerCount > 1 && !process.env.NODE_OPTIONS && process.argv[2] === "audit" && process.argv[3] === "signatures") {
    const source = verifierSource(process.argv[1]);
    if (source) parallelize(source, workerCount);
  }
} else {
  process.on("log", (level, ...args) => {
    try { parentPort.postMessage({ log: [level, ...args] }); }
    catch { parentPort.postMessage({ log: [level, format(...args)] }); }
  });
  process.on("time", (...args) => parentPort.postMessage({ time: args }));
  installTrustRootReuse(workerData.source);
  const VerifySignatures = loadNpmVerifier(workerData.source);
  parentPort.on("message", async ({ id, name, version, registry, options, registryConfig }) => {
    try {
      const context = { npm: { flatOptions: options }, buildRegistryConfig: () => registryConfig };
      const result = await VerifySignatures.prototype.verifySignatures.call(context, name, version, registry);
      parentPort.postMessage({ id, result });
    } catch (error) {
      const details = { name: error?.name, message: error?.message ?? String(error), code: error?.code, stack: error?.stack };
      try { parentPort.postMessage({ id, error: { ...error, ...details, cause: error?.cause } }); }
      catch { parentPort.postMessage({ id, error: details }); }
    }
  });
}
