import { cleanupRunnerDatabase, prepareRunnerDatabase } from "./prepared-runner-db";

const action = process.argv[2];
if (!["start", "cleanup"].includes(action)) throw new Error("Use prepare-runner-db.ts start or cleanup");
(action === "start" ? prepareRunnerDatabase() : cleanupRunnerDatabase()).catch((error) => {
  console.error(error instanceof Error ? error.message : "Runner database preparation failed");
  process.exitCode = 1;
});
