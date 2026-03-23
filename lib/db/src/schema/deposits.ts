import { pgTable, bigint, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const deposits = pgTable("deposits", {
  id: bigint("id", { mode: "bigint" }).primaryKey().generatedAlwaysAsIdentity(),
  userTelegramId: bigint("user_telegram_id", { mode: "bigint" }).notNull(),
  amountSol: text("amount_sol").notNull(),
  screenshotFileId: text("screenshot_file_id"),
  status: text("status").notNull().default("pending"),
  confirmedAt: timestamp("confirmed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const insertDepositSchema = createInsertSchema(deposits).omit({ createdAt: true });
export type InsertDeposit = z.infer<typeof insertDepositSchema>;
export type Deposit = typeof deposits.$inferSelect;
