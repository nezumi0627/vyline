import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/backend/storage/schema.ts",
  out: "./src/backend/storage/migrations",
});
