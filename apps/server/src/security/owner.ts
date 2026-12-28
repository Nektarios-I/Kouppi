import { getUserById } from "@kouppi/database";

/** The owner of the game is the account named in the server setting OWNER_USERNAME. */
export function isOwner(userId: string | undefined): boolean {
  const owner = process.env.OWNER_USERNAME?.trim().toLowerCase();
  return !!owner && !!userId && getUserById(userId)?.username.toLowerCase() === owner;
}
