import { bigint, timestamp, pgTable } from "drizzle-orm/pg-core";

export const bannedUsers = pgTable("banned_users", {
  telegramId: bigint("telegram_id", { mode: "bigint" }).primaryKey(),
  bannedAt: timestamp("banned_at").notNull().defaultNow(),
});

export type BannedUser = typeof bannedUsers.$inferSelect;