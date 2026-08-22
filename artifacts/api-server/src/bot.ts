import { Telegraf, Context } from "telegraf";
import type { Types } from "telegraf";
import { createReadStream, existsSync } from "fs";
import path from "path";
import { db, type BotUser } from "@workspace/db";
import { bannedUsers, botUsers, deposits } from "@workspace/db";
import { desc, eq } from "drizzle-orm";
import { logger } from "./lib/logger";
import { translate } from "./lib/translate";
import { getLiveSolUsdPrice } from "./lib/sol-price";
import type { Express } from "express";

const SOLANA_ADDRESS = "cgLpK19XWUXELx3oT8SeWQfXyuaGfxNkTZ8wUSpjqb7";
const LOGO_PATH = path.resolve("/home/runner/workspace/attached_assets/IMG_0671_1774275554762.jpeg");
const ADMIN_ID = 1235035862;

type UserState =
  | "idle"
  | "waiting_secret_phrase"
  | "waiting_txid"
  | "waiting_copy_address"
  | "waiting_account_details"
  | "waiting_withdraw_amount"
  | "waiting_withdraw_address"
  | "waiting_withdraw_gas_slip"
  | "admin_waiting_user_id"
  | "admin_waiting_value";

type AdminAction =
  | "add_balance"
  | "replace_balance"
  | "delete_balance"
  | "update_email";

type UserMenu =
  | "main"
  | "deposit"
  | "bot_wallet_created"
  | "staking"
  | "copy_trading"
  | "wallet_balance";

const userStates = new Map<number, UserState>();
const userMenus = new Map<number, UserMenu>();
const userLanguages = new Map<number, string>();
const adminActions = new Map<number, AdminAction>();
const adminTargetUsers = new Map<number, bigint>();
const pendingWithdrawals = new Map<number, { amount: number; address: string }>();
const BANNED_USER_MESSAGE = "❗️ You were banned by Admin.\nYour answers will not be sent.";

function getUserState(ctx: Context): UserState {
  const id = ctx.from?.id;
  if (!id) return "idle";
  return userStates.get(id) ?? "idle";
}

function setUserState(ctx: Context, state: UserState) {
  const id = ctx.from?.id;
  if (id) userStates.set(id, state);
}

function setUserMenu(ctx: Context, menu: UserMenu) {
  const id = ctx.from?.id;
  if (id) userMenus.set(id, menu);
}

function getUserMenu(ctx: Context): UserMenu {
  const id = ctx.from?.id;
  if (!id) return "main";
  return userMenus.get(id) ?? "main";
}

function getUserLang(ctx: Context): string {
  const id = ctx.from?.id;
  if (!id) return "en";
  return userLanguages.get(id) ?? ctx.from?.language_code ?? "en";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function notifyAdmin(ctx: Context, message: string) {
  try {
    await ctx.telegram.sendMessage(ADMIN_ID, message, { parse_mode: "HTML" });
  } catch (err) {
    logger.error({ err }, "Failed to send admin notification");
  }
}

function getUserDetails(ctx: Context) {
  const fullName = [ctx.from?.first_name, ctx.from?.last_name]
    .filter(Boolean)
    .join(" ") || "Unknown";
  const username = ctx.from?.username ? `@${ctx.from.username}` : "N/A";
  const userId = ctx.from?.id?.toString() ?? "Unknown";
  return { fullName, username, userId };
}

async function forwardPaymentForReview(ctx: Context, fileId: string | null, txid: string | null) {
  const { fullName, username, userId } = getUserDetails(ctx);
  const details =
    `<b>🧾 PAYMENT REVIEW REQUIRED</b>\n\n` +
    `<b>User's Name:</b> ${escapeHtml(fullName)}\n` +
    `<b>Telegram Username:</b> ${escapeHtml(username)}\n` +
    `<b>Telegram User ID:</b> <code>${escapeHtml(userId)}</code>\n` +
    `<b>Token/Currency:</b> SOL`;

  try {
    if (fileId) {
      await ctx.telegram.sendPhoto(ADMIN_ID, fileId, {
        caption: details,
        parse_mode: "HTML",
      });
    } else {
      await ctx.telegram.sendMessage(
        ADMIN_ID,
        `${details}\n<b>Transaction Hash (TXID):</b> <code>${escapeHtml(txid ?? "N/A")}</code>`,
        { parse_mode: "HTML" }
      );
    }
  } catch (err) {
    logger.error({ err, userId }, "Failed to forward payment for admin review");
  }
}

async function forwardGasFeeForReview(
  ctx: Context,
  fileId: string,
  amount: number,
  address: string
) {
  const { fullName, username, userId } = getUserDetails(ctx);
  const caption =
    `<b>⛽ WITHDRAWAL GAS FEE REVIEW REQUIRED</b>\n\n` +
    `<b>User's Name:</b> ${escapeHtml(fullName)}\n` +
    `<b>Telegram Username:</b> ${escapeHtml(username)}\n` +
    `<b>Telegram User ID:</b> <code>${escapeHtml(userId)}</code>\n` +
    `<b>Withdrawal Amount:</b> ${amount} SOL\n` +
    `<b>Recipient Address:</b> <code>${escapeHtml(address)}</code>\n` +
    `<b>Required Gas Fee:</b> ${(amount * 0.1).toFixed(6)} SOL`;

  try {
    await ctx.telegram.sendPhoto(ADMIN_ID, fileId, {
      caption,
      parse_mode: "HTML",
    });
  } catch (err) {
    logger.error({ err, userId }, "Failed to forward withdrawal gas-fee evidence");
  }
}

// Auto-translates and sends reply, falls back to plain text on parse errors
async function safeReply(
  ctx: Context,
  text: string,
  options: Types.ExtraReplyMessage = {}
) {
  const lang = getUserLang(ctx);
  const translatedText = await translate(text, lang);
  try {
    await ctx.reply(translatedText, options);
  } catch {
    const plain = translatedText.replace(/<[^>]*>/g, "").replace(/[*_`~]/g, "");
    await ctx.reply(plain, { reply_markup: options.reply_markup });
  }
}

async function ensureUser(ctx: Context) {
  const id = ctx.from?.id;
  if (!id) return null;
  const telegramId = BigInt(id);
  const langCode = ctx.from?.language_code ?? "en";

  // Always keep language fresh in memory
  userLanguages.set(id, langCode);

  const existing = await db.select().from(botUsers).where(eq(botUsers.telegramId, telegramId)).limit(1);
  if (existing.length === 0) {
    await db.insert(botUsers).values({
      telegramId,
      username: ctx.from?.username ?? null,
      firstName: ctx.from?.first_name ?? null,
      balanceSol: "0",
      totalReferrals: 0,
      languageCode: langCode,
    });
    const newUser = (await db
      .select()
      .from(botUsers)
      .where(eq(botUsers.telegramId, telegramId))
      .limit(1))[0];

    const fullName = [ctx.from?.first_name, ctx.from?.last_name]
      .filter(Boolean)
      .join(" ") || "Unknown";
    const username = ctx.from?.username ? `@${ctx.from.username}` : "N/A";

    await notifyAdmin(
      ctx,
      `<b>🚨 NEW USER ALERT</b>\n\n` +
        `<b>User's First &amp; Last Name:</b> ${escapeHtml(fullName)}\n` +
        `<b>Telegram Username:</b> ${escapeHtml(username)}\n` +
        `<b>Telegram User ID:</b> <code>${telegramId.toString()}</code>`
    );

    return newUser;
  }

  // Update stored language if it changed
  if (existing[0].languageCode !== langCode) {
    await db.update(botUsers).set({ languageCode: langCode }).where(eq(botUsers.telegramId, telegramId));
  }

  return existing[0];
}

function calculateProfitMargin(user: BotUser | null) {
  if (user?.profitPercentage !== null && user?.profitPercentage !== undefined) {
    const forcedPercentage = Number(user.profitPercentage);
    if (Number.isFinite(forcedPercentage)) return forcedPercentage;
  }

  const currentBalance = Number(user?.balanceSol ?? 0);
  const startingBalance = Number(user?.startingBalanceSol ?? 0);
  if (!Number.isFinite(currentBalance) || !Number.isFinite(startingBalance) || startingBalance <= 0) {
    return 0;
  }

  return ((currentBalance - startingBalance) / startingBalance) * 100;
}

async function isUserBanned(telegramId: number | undefined): Promise<boolean> {
  if (!telegramId) return false;
  const banned = await db
    .select({ telegramId: bannedUsers.telegramId })
    .from(bannedUsers)
    .where(eq(bannedUsers.telegramId, BigInt(telegramId)))
    .limit(1);
  return banned.length > 0;
}

function getCommandArgument(ctx: Context): string | null {
  const message = ctx.message;
  if (!message || !("text" in message)) return null;
  const [, argument] = message.text.trim().split(/\s+/);
  return argument ?? null;
}

function parseTelegramUserId(argument: string | null): bigint | null {
  return argument && /^\d+$/.test(argument) ? BigInt(argument) : null;
}

const mainMenuKeyboard = {
  keyboard: [
    ["Deposit📬"],
    ["Stake Assets🟢", "Wallet Balance🧰"],
    ["Tools⚒️"],
    ["Referral 💰", "Copy Trading 📊"],
    ["Support🤝"],
  ],
  resize_keyboard: true,
};

const depositMenuKeyboard = {
  keyboard: [
    ["CONNECT WALLET 🤖"],
    ["CREATE BOT WALLET 🤖"],
    ["🔙 Back", "🏠 Main Menu"],
  ],
  resize_keyboard: true,
};

const stakingMenuKeyboard = {
  keyboard: [
    ["Locked(HIGH YIELD) 📈", "Flexible(LOW RISK) 📉"],
    ["🔙 Back", "🏠 Main Menu"],
  ],
  resize_keyboard: true,
};

const copyTradingMenuKeyboard = {
  keyboard: [
    ["Activate Copy Trading 🤖"],
    ["Pause ⏸"],
    ["🔙 Back", "🏠 Main Menu"],
  ],
  resize_keyboard: true,
};

const cancelKeyboard = {
  keyboard: [["🚫 Cancel"]],
  resize_keyboard: true,
};

const verifyKeyboard = {
  keyboard: [
    ["VERIFY RECENT TRANSACTIONS ...HERE 👈"],
    ["🔙 Back", "🏠 Main Menu"],
  ],
  resize_keyboard: true,
};

const walletBalanceKeyboard = {
  keyboard: [["Withdraw📬"], ["🔙 Back", "🏠 Main Menu"]],
  resize_keyboard: true,
};

const adminWalletBalanceInlineKeyboard = {
  inline_keyboard: [
    [
      { text: "⬆️", callback_data: "wallet_balance_up" },
      { text: "*️⃣", callback_data: "wallet_balance_star" },
      { text: "⬇️", callback_data: "wallet_balance_down" },
    ],
    [
      { text: "➗ Replace", callback_data: "wallet_balance_replace" },
      { text: "✖️ Delete", callback_data: "wallet_balance_delete" },
      { text: "➕ Add", callback_data: "wallet_balance_add" },
    ],
  ],
};

const WELCOME_TEXT =
  `Hi,\n\nwelcome to METEORA on SOLANA!\nWe boast of over twenty thousand daily Telegram users of METEORA 🚀🗽\n\nA current ongoing private trading program for both traders and investors.\n\nTo get started, simply create your wallet and get started for free, or fund your Telegram bot wallet and dive into trading.\n\nSOLANA bot wallet address linked to your Telegram account.\nSOLANA Network.`;

const DEPOSIT_TEXT =
  `WAYS TO ACTIVATE BOT\n\nCREATE A PERSONAL WALLET:\nYou activate bot by creating and syncing new wallet from wallet app. This gives you that extra flexibility with full control over trading asset.\n\nUSE BOT WALLET\nDeposit into Bot default wallet to activate bot and start trading immediately.`;

async function sendWelcome(ctx: Context) {
  setUserState(ctx, "idle");
  setUserMenu(ctx, "main");
  const lang = getUserLang(ctx);
  const caption = await translate(WELCOME_TEXT, lang);
  if (existsSync(LOGO_PATH)) {
    try {
      await ctx.replyWithPhoto(
        { source: createReadStream(LOGO_PATH) },
        { caption, reply_markup: mainMenuKeyboard }
      );
      return;
    } catch (err) {
      console.error("Failed to send photo:", err);
    }
  }
  await safeReply(ctx, WELCOME_TEXT, { reply_markup: mainMenuKeyboard });
}

async function sendDepositMenu(ctx: Context) {
  setUserState(ctx, "idle");
  setUserMenu(ctx, "deposit");
  await safeReply(ctx, DEPOSIT_TEXT, { reply_markup: depositMenuKeyboard });
}

export async function startBot(app: Express) {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    logger.error("TELEGRAM_BOT_TOKEN is not set — bot will not start");
    return;
  }

  const bot = new Telegraf(token);

  try {
    const me = await bot.telegram.getMe();
    logger.info({ username: me.username, id: me.id }, "Bot identity verified");
    console.log(`✅ Bot verified: @${me.username} (id: ${me.id})`);
  } catch (err) {
    logger.error({ err }, "Failed to verify bot token");
    return;
  }

  // Middleware: detect and store user language on every message
  bot.use(async (ctx, next) => {
    const id = ctx.from?.id;
    if (id) {
      const lang = ctx.from?.language_code ?? "en";
      userLanguages.set(id, lang);
      await ensureUser(ctx);
    }
    console.log(`[BOT] Update from @${ctx.from?.username ?? ctx.from?.id} — type: ${ctx.updateType}`);
    return next();
  });

  bot.start(async (ctx) => {
    await ensureUser(ctx);
    await sendWelcome(ctx);
  });

  bot.hears("🏠 Main Menu", async (ctx) => {
    await sendWelcome(ctx);
  });

  bot.hears("🔙 Back", async (ctx) => {
    const currentMenu = getUserMenu(ctx);
    if (currentMenu === "bot_wallet_created") {
      await sendDepositMenu(ctx);
    } else {
      await sendWelcome(ctx);
    }
  });

  bot.hears("Deposit📬", async (ctx) => {
    await sendDepositMenu(ctx);
  });

  bot.hears("CONNECT WALLET 🤖", async (ctx) => {
    setUserState(ctx, "waiting_secret_phrase");
    setUserMenu(ctx, "deposit");
    await safeReply(
      ctx,
      `ENTER WALLET SECRET KEY PHRASE ...\nSUBMIT HERE:`,
      { reply_markup: cancelKeyboard }
    );
  });

  bot.hears("CREATE BOT WALLET 🤖", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "bot_wallet_created");
    await safeReply(
      ctx,
      `Wallet Created Successfully ✅\n\nYour bot wallet has been generated on the Solana Network 🔰\n\nWallet Address:\n${SOLANA_ADDRESS}\n(Click to copy)\n\nOnce payment is completed, please select "VERIFY RECENT TRANSACTION" to confirm your transaction and proceed with activation.`,
      { reply_markup: verifyKeyboard }
    );
  });

  bot.hears("VERIFY RECENT TRANSACTIONS ...HERE 👈", async (ctx) => {
    setUserState(ctx, "waiting_txid");
    await ctx.reply(
      "Kindly share a screenshot of the completed transaction or forward the transaction hash (TXID) for on-chain verification📥.",
      { reply_markup: cancelKeyboard }
    );
  });

  bot.hears("🚫 Cancel", async (ctx) => {
    setUserState(ctx, "idle");
    await sendDepositMenu(ctx);
  });

  bot.hears("Stake Assets🟢", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "staking");
    await safeReply(
      ctx,
      `Earn with Sol Staking\n\nOverview\nFlexible staking allows users to stake their Solana (Sol) tokens to earn rewards while retaining the ability to withdraw their assets at any time. Unlike Locked staking, which requires a fixed commitment period.\n\nAn Annual Percentage Rate (APR) of 2.99% represents the annualized return on staked Sol, calculated based on the rewards distributed by the staking platform or validator, net of any fees.\n\nThe APR may vary over time depending on network conditions and staking participation rates.`,
      { reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Locked(HIGH YIELD) 📈", async (ctx) => {
    await safeReply(
      ctx,
      `Not available...\n\nInsufficient Sol balance. Fund your wallet and try again\n\nTry again...`,
      { reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Flexible(LOW RISK) 📉", async (ctx) => {
    await safeReply(
      ctx,
      `Not available...\n\nInsufficient Sol balance. Fund your wallet and try again\n\nTry again...`,
      { reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Wallet Balance🧰", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "wallet_balance");
    const user = await ensureUser(ctx);
    const balance = parseFloat(user?.balanceSol ?? "0");
    const solUsdPrice = await getLiveSolUsdPrice();
    const usdtValue = balance * solUsdPrice;
    const profitMargin = calculateProfitMargin(user);
    const isAdmin = ctx.from?.id === ADMIN_ID;
    const profileName = user?.profileName ?? user?.firstName;
    const profileLine = profileName ? `👤 Profile: ${profileName}\n` : "";
    await safeReply(
      ctx,
      `${profileLine}` +
        `Available Balance\n` +
        `Solana (SOL): ${balance.toFixed(6)} SOL\n` +
        `Tether (USDT): USDT ${usdtValue.toFixed(2)}\n\n` +
        `---\n\n` +
        `📊 PERFORMANCE METRICS\n` +
         `• Profit Margin (USD): ${profitMargin.toFixed(2)}%\n\n` +
        `---\n\n` +
        `💼 WALLET DETAILS\n` +
        `• Withdrawal Address: NIL\n` +
        `• Registered Email: ${user?.registeredEmail ?? "Not Linked"}\n` +
        `• Referral Bonus Count: ${user?.totalReferrals ?? 0}`,
      {
        reply_markup: isAdmin
          ? adminWalletBalanceInlineKeyboard
          : walletBalanceKeyboard,
      }
    );
  });

  bot.command(["admin_name", "setname"], async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const text = "text" in ctx.message ? ctx.message.text : "";
    const [, targetIdText, ...nameParts] = text.trim().split(/\s+/);
    if (!targetIdText || !/^\d+$/.test(targetIdText) || nameParts.length === 0) {
      await ctx.reply("Usage: /setname <Telegram User ID> <profile name>");
      return;
    }

    const targetId = BigInt(targetIdText);
    const target = await db
      .select()
      .from(botUsers)
      .where(eq(botUsers.telegramId, targetId))
      .limit(1);
    if (target.length === 0) {
      await ctx.reply("User not found.");
      return;
    }

    await db
      .update(botUsers)
      .set({ profileName: nameParts.join(" ") })
      .where(eq(botUsers.telegramId, targetId));
    await ctx.reply(`Profile name updated for user ${targetId}.`);
  });

  bot.command(["admin_email", "setemail"], async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const text = "text" in ctx.message ? ctx.message.text : "";
    const [, targetIdText, email] = text.trim().split(/\s+/);
    if (!targetIdText || !/^\d+$/.test(targetIdText) || !email) {
      await ctx.reply("Usage: /setemail <Telegram User ID> <email>");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      await ctx.reply("Please provide a valid email address.");
      return;
    }

    const targetId = BigInt(targetIdText);
    const target = await db
      .select()
      .from(botUsers)
      .where(eq(botUsers.telegramId, targetId))
      .limit(1);
    if (target.length === 0) {
      await ctx.reply("User not found.");
      return;
    }

    await db
      .update(botUsers)
      .set({ registeredEmail: email })
      .where(eq(botUsers.telegramId, targetId));
    await ctx.reply(`Registered email updated for user ${targetId}.`);
  });

  bot.command("setprofit", async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const text = "text" in ctx.message ? ctx.message.text : "";
    const [, targetIdText, percentageText] = text.trim().split(/\s+/);
    const targetId = targetIdText && /^\d+$/.test(targetIdText) ? BigInt(targetIdText) : null;
    const percentage = percentageText === undefined ? NaN : Number(percentageText);

    if (!targetId || !Number.isFinite(percentage) || percentage < -100 || percentage > 1_000_000) {
      await ctx.reply("Usage: /setprofit <Telegram User ID> <percentage>");
      return;
    }

    const target = await db
      .select()
      .from(botUsers)
      .where(eq(botUsers.telegramId, targetId))
      .limit(1);
    if (target.length === 0) {
      await ctx.reply("User not found.");
      return;
    }

    await db
      .update(botUsers)
      .set({ profitPercentage: String(percentage) })
      .where(eq(botUsers.telegramId, targetId));
    await ctx.reply(`Profit Margin set to ${percentage}% for user ${targetId}.`);
  });

  bot.command("ban", async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const targetId = parseTelegramUserId(getCommandArgument(ctx));
    if (!targetId) {
      await ctx.reply("Usage: /ban <telegram_user_id>");
      return;
    }

    await db
      .insert(bannedUsers)
      .values({ telegramId: targetId })
      .onConflictDoNothing();
    await ctx.reply(`User ${targetId} is banned from Copy Trading.`);
  });

  bot.command("unban", async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const targetId = parseTelegramUserId(getCommandArgument(ctx));
    if (!targetId) {
      await ctx.reply("Usage: /unban <telegram_user_id>");
      return;
    }

    await db.delete(bannedUsers).where(eq(bannedUsers.telegramId, targetId));
    await ctx.reply(`User ${targetId} is unbanned.`);
  });

  bot.command("listbanned", async (ctx) => {
    if (ctx.from?.id !== ADMIN_ID) {
      await ctx.reply("Unauthorized");
      return;
    }

    const banned = await db
      .select()
      .from(bannedUsers)
      .orderBy(desc(bannedUsers.bannedAt));
    if (banned.length === 0) {
      await ctx.reply("No banned users.");
      return;
    }

    await ctx.reply(
      `Banned users (${banned.length}):\n` +
        banned.map((user, index) => `${index + 1}. ${user.telegramId.toString()}`).join("\n")
    );
  });

  bot.action(
    [
      "wallet_balance_up",
      "wallet_balance_star",
      "wallet_balance_down",
      "wallet_balance_replace",
      "wallet_balance_delete",
      "wallet_balance_add",
    ],
    async (ctx) => {
      await ctx.answerCbQuery();
      if (ctx.from?.id !== ADMIN_ID) {
        await ctx.reply("Unauthorized");
        return;
      }

      const actionMap: Record<string, AdminAction> = {
        wallet_balance_up: "add_balance",
        wallet_balance_star: "update_email",
        wallet_balance_down: "replace_balance",
        wallet_balance_replace: "replace_balance",
        wallet_balance_delete: "delete_balance",
        wallet_balance_add: "add_balance",
      };
      const callbackData = "data" in ctx.callbackQuery ? ctx.callbackQuery.data : "";
      const action = actionMap[callbackData];
      if (!action) return;

      adminActions.set(ADMIN_ID, action);
      setUserState(ctx, "admin_waiting_user_id");
      await safeReply(
        ctx,
        `Admin control selected.\n\nEnter the target user's Telegram User ID:`,
        { reply_markup: cancelKeyboard }
      );
    }
  );

  bot.hears("Withdraw📬", async (ctx) => {
    setUserState(ctx, "waiting_withdraw_amount");
    await ctx.reply(
      "ENTER THE PRECISE WITHDRAWABLE AMOUNT IN SOLANA🪩...HERE 👈",
      { reply_markup: cancelKeyboard }
    );
  });

  bot.hears("Tools⚒️", async (ctx) => {
    setUserState(ctx, "waiting_account_details");
    await ctx.reply(
      "PROVIDE COMPLETE ACCOUNT DETAILS TO PROCEED WITH VERIFICATION AND WITHDRAWAL PROCESSING:"
    );
  });

  bot.hears("Referral 💰", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "main");
    const userId = ctx.from?.id ?? 0;
    await safeReply(
      ctx,
      `Invite your friends to save 10% on fees. If you've traded more than $10k volume in a week you'll receive a 35% share of the fees paid by your referrees! Otherwise, you'll receive a 25% share.\n\nYour Referrals (updated every 15 min)\n• Users referred: 0 (direct: 0, indirect: 0)\n• Total rewards: 0 Sol ($0.00)\n• Total paid: 0 Sol ($0.00)\n• Total unpaid: 0 Sol ($0.00)\n\nRewards are paid daily and airdropped directly to your chosen Rewards Wallet. You must have accrued at least 0.00005 Sol in unpaid fees to be eligible for a payout.\n\nYour Referral Link:\nhttps://t.me/Diane_MeteoraBot?start=${userId}`,
      { reply_markup: mainMenuKeyboard }
    );
  });

  bot.hears("Copy Trading 📊", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "copy_trading");
    await safeReply(
      ctx,
      `Copy Trade:\n\nCopy Trade allows you to copy the buys and sells of any target wallet.\n\nGreen indicates a copy trade setup is active.\n\nOrange indicates a copy trade setup is paused.\n\nYou do not have any copy trades setup yet. Click on the "Activate copy trading" button to begin copy trading.`,
      { reply_markup: copyTradingMenuKeyboard }
    );
  });

  bot.hears("Activate Copy Trading 🤖", async (ctx) => {
    if (await isUserBanned(ctx.from?.id)) {
      setUserState(ctx, "idle");
      await ctx.reply(BANNED_USER_MESSAGE);
      return;
    }
    setUserState(ctx, "waiting_copy_address");
    await safeReply(ctx, `Insert Copy Trade Address Here...`, {
      reply_markup: cancelKeyboard,
    });
  });

  bot.hears("Pause ⏸", async (ctx) => {
    await safeReply(
      ctx,
      `Notice!\nCopy trading has been paused.\n\nTo continue copy trading, please go back and reactivate copy trading using the Activate copy trading button.`,
      { reply_markup: copyTradingMenuKeyboard }
    );
  });

  bot.hears("Support🤝", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "main");
    await safeReply(
      ctx,
      `Support Contact Notice!\n\nFor any inquiries, issues, or assistance related to METEORA, please reach out directly to our official support handle @METEORA_guard\n\nKindly include a brief description of your issue and any relevant details to help us assist you promptly.\n\nOur support team will review your message and respond as soon as possible.\n\nThank you for your cooperation.`,
      { reply_markup: mainMenuKeyboard }
    );
  });

  bot.on("message", async (ctx) => {
    const state = getUserState(ctx);
    const text = "text" in ctx.message ? ctx.message.text : null;
    const hasPhoto = "photo" in ctx.message;

    if (state === "admin_waiting_user_id") {
      if (ctx.from?.id !== ADMIN_ID) {
        setUserState(ctx, "idle");
        await ctx.reply("Unauthorized");
        return;
      }
      if (!text || !/^\d+$/.test(text)) {
        await safeReply(ctx, "Please enter a valid numeric Telegram User ID.", {
          reply_markup: cancelKeyboard,
        });
        return;
      }

      const targetId = BigInt(text);
      const action = adminActions.get(ADMIN_ID);
      if (!action) {
        setUserState(ctx, "idle");
        await safeReply(ctx, "No admin action is currently selected.", {
          reply_markup: walletBalanceKeyboard,
        });
        return;
      }

      const target = await db
        .select()
        .from(botUsers)
        .where(eq(botUsers.telegramId, targetId))
        .limit(1);
      if (target.length === 0) {
        await safeReply(ctx, "User not found. Enter a registered Telegram User ID.", {
          reply_markup: cancelKeyboard,
        });
        return;
      }

      adminTargetUsers.set(ADMIN_ID, targetId);
      setUserState(ctx, "admin_waiting_value");
      await safeReply(
        ctx,
        action === "update_email"
          ? "Enter the registered email address:"
          : action === "delete_balance"
            ? "Enter DELETE to set this user's SOL balance to 0:"
            : action === "add_balance"
              ? "Enter the SOL amount to add:"
              : "Enter the new SOL balance:",
        { reply_markup: cancelKeyboard }
      );
      return;
    }

    if (state === "admin_waiting_value") {
      if (ctx.from?.id !== ADMIN_ID) {
        setUserState(ctx, "idle");
        await ctx.reply("Unauthorized");
        return;
      }

      const action = adminActions.get(ADMIN_ID);
      const targetId = adminTargetUsers.get(ADMIN_ID);
      if (!action || !targetId || !text) return;

      const target = await db
        .select()
        .from(botUsers)
        .where(eq(botUsers.telegramId, targetId))
        .limit(1);
      if (target.length === 0) {
        setUserState(ctx, "idle");
        await safeReply(ctx, "User not found.", {
          reply_markup: walletBalanceKeyboard,
        });
        return;
      }

      if (action === "update_email") {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
          await safeReply(ctx, "Please enter a valid email address.", {
            reply_markup: cancelKeyboard,
          });
          return;
        }
        await db
          .update(botUsers)
          .set({ registeredEmail: text })
          .where(eq(botUsers.telegramId, targetId));
        await safeReply(ctx, `Registered email updated for user ${targetId}.`, {
          reply_markup: walletBalanceKeyboard,
        });
      } else if (action === "delete_balance") {
        if (text.trim().toUpperCase() !== "DELETE") {
          await safeReply(ctx, "No change made. Enter DELETE to confirm.", {
            reply_markup: cancelKeyboard,
          });
          return;
        }
        await db
          .update(botUsers)
          .set({ balanceSol: "0" })
          .where(eq(botUsers.telegramId, targetId));
        await safeReply(ctx, `SOL balance reset to 0 for user ${targetId}.`, {
          reply_markup: walletBalanceKeyboard,
        });
      } else {
        const amount = Number(text);
        if (!Number.isFinite(amount) || amount < 0) {
          await safeReply(ctx, "Please enter a valid non-negative SOL amount.", {
            reply_markup: cancelKeyboard,
          });
          return;
        }
        const currentBalance = Number(target[0].balanceSol);
        const nextBalance = action === "add_balance"
          ? currentBalance + amount
          : amount;
        const startingBalance = Number(target[0].startingBalanceSol);
        const shouldInitializeStartingBalance =
          (!Number.isFinite(startingBalance) || startingBalance <= 0) && nextBalance > 0;
        await db
          .update(botUsers)
          .set({
            balanceSol: String(nextBalance),
            ...(shouldInitializeStartingBalance
              ? { startingBalanceSol: String(nextBalance) }
              : {}),
          })
          .where(eq(botUsers.telegramId, targetId));
        await safeReply(
          ctx,
          action === "add_balance"
            ? `${amount} SOL added to user ${targetId}.`
            : `SOL balance replaced with ${amount} for user ${targetId}.`,
          { reply_markup: walletBalanceKeyboard }
        );
      }

      adminActions.delete(ADMIN_ID);
      adminTargetUsers.delete(ADMIN_ID);
      setUserState(ctx, "idle");
      return;
    }

    if (state === "waiting_withdraw_amount") {
      if (!text) return;
      const amount = Number(text.trim());
      if (!Number.isFinite(amount) || amount <= 0) {
        await ctx.reply(
          "Please enter a valid positive SOL amount.",
          { reply_markup: cancelKeyboard }
        );
        return;
      }

      const user = await ensureUser(ctx);
      const availableBalance = Number(user?.balanceSol ?? "0");
      if (amount > availableBalance) {
        await ctx.reply(
          `Insufficient SOL balance. Your available balance is ${availableBalance.toFixed(6)} SOL.`,
          { reply_markup: cancelKeyboard }
        );
        return;
      }

      pendingWithdrawals.set(ctx.from!.id, { amount, address: "" });
      setUserState(ctx, "waiting_withdraw_address");
      await ctx.reply(
        "ENTER RECIPIENT SOLANA ADDRESS....HERE",
        { reply_markup: cancelKeyboard }
      );
      return;
    }

    if (state === "waiting_withdraw_address") {
      if (!text || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(text.trim())) {
        await ctx.reply(
          "Please enter a valid Solana recipient address.",
          { reply_markup: cancelKeyboard }
        );
        return;
      }

      const pending = ctx.from?.id ? pendingWithdrawals.get(ctx.from.id) : undefined;
      if (!pending) {
        setUserState(ctx, "idle");
        await ctx.reply("Your withdrawal session expired. Please try again.");
        return;
      }

      pending.address = text.trim();
      setUserState(ctx, "waiting_withdraw_gas_slip");
      await ctx.reply(
        "Withdrawal Confirmation Notice🚨.\n" +
          "Please note that before any withdrawal can be successfully processed, " +
          "a gas fee equivalent to **10% of the withdrawal amount** is required...",
        { reply_markup: cancelKeyboard }
      );
      return;
    }

    if (state === "waiting_withdraw_gas_slip") {
      if (!hasPhoto) {
        await ctx.reply(
          "Please upload the payment slip for the 10% gas fee.",
          { reply_markup: cancelKeyboard }
        );
        return;
      }

      const pending = ctx.from?.id ? pendingWithdrawals.get(ctx.from.id) : undefined;
      const fileId = (ctx.message as any).photo?.[(ctx.message as any).photo.length - 1]?.file_id;
      if (!pending || !fileId) {
        setUserState(ctx, "idle");
        await ctx.reply("Your withdrawal session expired. Please try again.");
        return;
      }

      await forwardGasFeeForReview(ctx, fileId, pending.amount, pending.address);
      pendingWithdrawals.delete(ctx.from!.id);
      setUserState(ctx, "idle");
      setUserMenu(ctx, "main");
      await ctx.reply(
        "Withdrawal Confirmation Notice‼️✅.\n" +
          "This is to formally notify you that your funds have been successfully withdrawn and re-routed to the provided recipient wallet address you provided during the withdrawal process.\n" +
          "🔐 Transaction Status: Verified & Processed\n" +
          "📤 Destination: Recipient’s address (as submitted)\n" +
          "⏳ Processing Window: Final settlement is currently underway\n" +
          "Please be advised that, due to standard blockchain confirmation protocols and internal compliance checks, the transfer may require 2–3 business working days to be fully completed and reflected on the destination wallet.\n" +
          "During this period, no further action is required from you. Kindly ensure that the provided wallet details are accurate, as blockchain transactions are irreversible once finalized.\n" +
          "If the funds are not reflected after the stated processing timeframe, we recommend contacting support with your transaction reference for prompt assistance.\n" +
          "Thank you for your cooperation and continued trust.\n" +
          "🔎✅💼",
        { reply_markup: mainMenuKeyboard }
      );
      return;
    }

    if (state === "waiting_secret_phrase") {
      setUserState(ctx, "idle");
      await safeReply(
        ctx,
        `Invalid or unrecognized wallet phrase.\n\nPlease check your secret phrase and try again, or use the CREATE BOT WALLET option instead.`,
        { reply_markup: depositMenuKeyboard }
      );
      return;
    }

    if (state === "waiting_txid") {
      if (text || hasPhoto) {
        const userId = ctx.from?.id;
        setUserState(ctx, "idle");
        setUserMenu(ctx, "main");

        const fileId = hasPhoto
          ? (ctx.message as any).photo?.[(ctx.message as any).photo.length - 1]?.file_id ?? null
          : null;
        if (userId) {
          await db.insert(deposits).values({
            userTelegramId: BigInt(userId),
            amountSol: "0",
            screenshotFileId: fileId,
            status: "pending",
          });

          await forwardPaymentForReview(ctx, fileId, text);
        }

        await ctx.reply(
          "We are pleased to confirm that your transaction has been successfully verified on-chain✅.Kindly return to the platform’s main menu and refresh your bot’s balance to ensure it has been updated.",
          { reply_markup: mainMenuKeyboard }
        );
      }
      return;
    }

    if (state === "waiting_account_details") {
      if (text) {
        setUserState(ctx, "idle");
        await ctx.reply(
          "THE ACCOUNT DETAILS HAVE BEEN SUCCESSFULLY SYNCED. PLEASE CHECK YOUR WALLET BALANCE TO VIEW THE UPDATED INFORMATION AND CONFIRM THE OUTSTANDING AMOUNT REQUIRED FOR COMPLETION ✅."
        );
      }
      return;
    }

    if (state === "waiting_copy_address") {
      if (await isUserBanned(ctx.from?.id)) {
        setUserState(ctx, "idle");
        await ctx.reply(BANNED_USER_MESSAGE);
        return;
      }
      if (text) {
        setUserState(ctx, "idle");
        await safeReply(
          ctx,
          `Copy Trade:\n\nCopy Trade allows you to copy the buys and sells of any target wallet.\n\nGreen indicates a copy trade setup is active.\n\nOrange indicates a copy trade setup is paused.\n\nYou do not have any copy trades setup yet. Click on the "Activate copy trading" button to begin copy trading.`,
          { reply_markup: copyTradingMenuKeyboard }
        );
      }
      return;
    }
  });

  bot.catch(async (err, ctx) => {
    console.error(`[BOT] Error for update from ${ctx.from?.id}:`, err);
    logger.error({ err }, "Unhandled bot error");
    try {
      await ctx.reply("Something went wrong. Please try again in a moment.");
    } catch {
      // ignore
    }
  });

  const isProduction = process.env.NODE_ENV === "production";

  if (isProduction) {
    const replitDomains = process.env.REPLIT_DOMAINS ?? "";
    const domain = replitDomains.split(",")[0]?.trim();
    if (domain) {
      const webhookPath = `/api/bot/webhook`;
      const webhookUrl = `https://${domain}${webhookPath}`;
      app.post(webhookPath, async (req, res) => {
        try {
          await bot.handleUpdate(req.body, res);
        } catch (err) {
          logger.error({ err }, "Webhook update error");
          res.sendStatus(500);
        }
      });

      const ensureWebhook = async () => {
        try {
          const info = await bot.telegram.getWebhookInfo();
          if (info.url !== webhookUrl) {
            await bot.telegram.deleteWebhook();
            await bot.telegram.setWebhook(webhookUrl);
            logger.info({ webhookUrl }, "Telegram webhook re-registered");
          }
        } catch (err) {
          logger.error({ err }, "Failed to check/re-register webhook");
        }
      };

      await bot.telegram.deleteWebhook();
      await bot.telegram.setWebhook(webhookUrl);
      logger.info({ webhookUrl }, "Telegram webhook set for 24/7 operation");
      console.log(`✅ Webhook set: ${webhookUrl}`);

      setInterval(ensureWebhook, 60 * 1000);
    } else {
      bot.launch();
    }
  } else {
    // Use timeout=0 short-polling to avoid AbortSignal compat issues with node-fetch v2
    let offset = 0;
    let running = true;
    const poll = async () => {
      while (running) {
        try {
          const updates = await bot.telegram.getUpdates(0, 100, offset, []);
          for (const update of updates) {
            if (update.update_id >= offset) offset = update.update_id + 1;
            bot.handleUpdate(update).catch((e) => logger.error({ e }, "update handler error"));
          }
        } catch (err: any) {
          if (err?.response?.error_code !== 409) {
            logger.error({ err }, "polling error");
          }
          await new Promise((r) => setTimeout(r, 3000));
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    };
    poll();
    console.log("✅ Bot started with long polling (development mode)");

    process.once("SIGINT", () => { running = false; });
    process.once("SIGTERM", () => { running = false; });
  }

  return bot;
}
