/**
 * node packages/database/dist/backupCli.js backup  <file>   copy the cloud database to a file
 * node packages/database/dist/backupCli.js test    <file>   restore the file into a temporary database
 * node packages/database/dist/backupCli.js restore <file>   restore into an EMPTY cloud database
 *
 * Reads TURSO_DATABASE_URL, TURSO_AUTH_TOKEN and BACKUP_PASSPHRASE from the environment.
 */
import { backupCloud, restoreBackup } from "./backup.js";
import { connectCloud } from "./cloud.js";

const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function main() {
  const [command, file] = process.argv.slice(2);
  if (!file || !["backup", "test", "restore"].includes(command ?? "")) {
    throw new Error("Usage: backupCli.js backup|test|restore <file>");
  }
  const passphrase = need("BACKUP_PASSPHRASE");
  let result: Record<string, number>;
  if (command === "test") {
    const client = connectCloud(":memory:");
    result = await restoreBackup(file, passphrase, client);
    client.close();
  } else {
    const client = connectCloud(need("TURSO_DATABASE_URL"), process.env.TURSO_AUTH_TOKEN);
    result = await (command === "backup" ? backupCloud(client, file, passphrase) : restoreBackup(file, passphrase, client));
    client.close();
  }
  // Only totals: the log of a public repository is public too.
  const total = Object.values(result).reduce((sum, n) => sum + n, 0);
  console.log(`${command} ok: ${Object.keys(result).length} tables, ${total} rows`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
