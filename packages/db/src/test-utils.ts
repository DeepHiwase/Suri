import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import * as schema from "./schema";
import type { SuriDatabase } from "./client";

export interface TestDbContext {
  db: SuriDatabase;
  client: PGlite;
  close: () => Promise<void>;
}

const MIGRATIONS_FOLDER = path.resolve(import.meta.dir, "../drizzle");

export async function createTestDb(): Promise<TestDbContext> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });

  return {
    // PGlite Drizzle instance shares the exact Postgres query/transaction API
    db: db as unknown as SuriDatabase,
    client,
    close: async () => {
      await client.close();
    },
  };
}
