import { pgTable, bigint, text, integer, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const botUsers = pgTable("bot_users", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  telegramId: bigint("telegram_id", { mode: "bigint" }).notNull().unique(),
  username: text("username"),
  firstName: text("first_name"),
  profileName: text("profile_name"),
  registeredEmail: text("registered_email"),
  balanceSol: text("balance_sol").notNull().default("0"),
  startingBalanceSol: text("starting_balance_sol").notNull().default("0"),
  profitPercentage: text("profit_percentage"),
  totalReferrals: integer("total_referrals").notNull().default(0),
  languageCode: text("language_code").notNull().default("en"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertBotUserSchema = createInsertSchema(botUsers).omit({ createdAt: true });
export type InsertBotUser = z.infer<typeof insertBotUserSchema>;
export type BotUser = typeof botUsers.$inferSelect;
