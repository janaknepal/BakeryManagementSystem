import { defineConfig } from 'drizzle-kit';

// Migrations are generated from src/db/schema.ts (no database connection needed).
// Hand-written SQL (triggers, functions) lives in custom migrations created with
// `npx drizzle-kit generate --custom --name=<name>`.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
