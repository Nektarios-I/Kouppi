/**
 * node packages/database/dist/reportsCli.js
 *
 * Ends with an error while reports are waiting, so that GitHub sends the owner an email.
 * Prints only totals: the log of a public repository is public too.
 */
import { connectCloud } from "./cloud.js";

async function main() {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url) throw new Error("TURSO_DATABASE_URL is not set");
  const client = connectCloud(url, process.env.TURSO_AUTH_TOKEN);
  try {
    const table = await client.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reports'");
    const waiting = table.rows.length
      ? Number((await client.execute("SELECT COUNT(*) AS n FROM reports WHERE done = 0")).rows[0]!.n)
      : 0;
    if (waiting > 0) throw new Error(`${waiting} report(s) waiting: read them at /owner on the website and press Finished`);
    console.log("No reports waiting");
  } finally {
    client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
