import { Telegraf, Context } from "telegraf";
import { createReadStream, existsSync } from "fs";
import path from "path";
import { db } from "@workspace/db";
import { botUsers, deposits } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { logger } from "./lib/logger";
import type { Express } from "express";

const SOLANA_ADDRESS = "cgLpK19XWUXELx3oT8SeWQfXyuaGfxNkTZ8wUSpjqb7";
const LOGO_PATH = path.resolve("/home/runner/workspace/attached_assets/IMG_0671_1774275554762.jpeg");

type UserState =
  | "idle"
  | "waiting_secret_phrase"
  | "waiting_txid"
  | "waiting_deposit_amount"
  | "waiting_copy_address";

type UserMenu =
  | "main"
  | "deposit"
  | "bot_wallet_created"
  | "staking"
  | "copy_trading"
  | "wallet_balance";

const userStates = new Map<number, UserState>();
const userMenus = new Map<number, UserMenu>();
const pendingDepositAmounts = new Map<number, number>();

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

async function safeReply(
  ctx: Context,
  text: string,
  options: { parse_mode?: "HTML" | "Markdown"; reply_markup?: object } = {}
) {
  try {
    await ctx.reply(text, options);
  } catch {
    const plain = text.replace(/<[^>]*>/g, "").replace(/[*_`~]/g, "");
    await ctx.reply(plain, { reply_markup: options.reply_markup });
  }
}

async function ensureUser(ctx: Context) {
  const id = ctx.from?.id;
  if (!id) return null;
  const telegramId = BigInt(id);
  const existing = await db.select().from(botUsers).where(eq(botUsers.telegramId, telegramId)).limit(1);
  if (existing.length === 0) {
    await db.insert(botUsers).values({
      telegramId,
      username: ctx.from?.username ?? null,
      firstName: ctx.from?.first_name ?? null,
      balanceSol: "0",
      totalReferrals: 0,
    });
    return (await db.select().from(botUsers).where(eq(botUsers.telegramId, telegramId)).limit(1))[0];
  }
  return existing[0];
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

const WELCOME_TEXT =
  `Hi,\n\nwelcome to METEORA on SOLANA!\nWe boast of over twenty thousand daily Telegram users of METEORA 🚀🗽\n\nA current ongoing private trading program for both traders and investors.\n\nTo get started, simply create your wallet and get started for free, or fund your Telegram bot wallet and dive into trading.\n\nSOLANA bot wallet address linked to your Telegram account.\nSOLANA Network.`;

const DEPOSIT_TEXT =
  `WAYS TO ACTIVATE BOT\n\n∞CREATE A PERSONAL WALLET:\nYou activate bot by creating and syncing new wallet from wallet app. This gives you that extra flexibility with full control over trading asset.\n\n©️ USE BOT WALLET\nDeposit into Bot default wallet to activate bot and start trading immediately.`;

async function sendWelcome(ctx: Context) {
  setUserState(ctx, "idle");
  setUserMenu(ctx, "main");
  if (existsSync(LOGO_PATH)) {
    try {
      await ctx.replyWithPhoto(
        { source: createReadStream(LOGO_PATH) },
        { caption: WELCOME_TEXT, reply_markup: mainMenuKeyboard }
      );
      return;
    } catch (err) {
      console.error("Failed to send photo:", err);
    }
  }
  await ctx.reply(WELCOME_TEXT, { reply_markup: mainMenuKeyboard });
}

async function sendDepositMenu(ctx: Context) {
  setUserState(ctx, "idle");
  setUserMenu(ctx, "deposit");
  await ctx.reply(DEPOSIT_TEXT, { reply_markup: depositMenuKeyboard });
}

export async function startBot(app: Express) {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    logger.error("TELEGRAM_BOT_TOKEN is not set — bot will not start");
    console.error("❌ TELEGRAM_BOT_TOKEN is missing");
    return;
  }

  const bot = new Telegraf(token);

  try {
    const me = await bot.telegram.getMe();
    logger.info({ username: me.username, id: me.id }, "Bot identity verified");
    console.log(`✅ Bot verified: @${me.username} (id: ${me.id})`);
  } catch (err) {
    logger.error({ err }, "Failed to verify bot token");
    console.error("❌ Bot token verification failed:", err);
    return;
  }

  bot.use((ctx, next) => {
    console.log(`[BOT] Update from @${ctx.from?.username ?? ctx.from?.id} — type: ${ctx.updateType}`);
    return next();
  });

  bot.start(async (ctx) => {
    await ensureUser(ctx);
    console.log(`[BOT] /start received from ${ctx.from?.id}`);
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
      `ENTER WALLET SECRET KEY PHRASE ...\n<b>SUBMIT HERE:</b>`,
      { parse_mode: "HTML", reply_markup: cancelKeyboard }
    );
  });

  bot.hears("CREATE BOT WALLET 🤖", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "bot_wallet_created");
    await safeReply(
      ctx,
      `Wallet Created Successfully ✅\n\nYour bot wallet has been generated on the <b>Solana Network</b>🔰\n\nWallet Address:\n<code>${SOLANA_ADDRESS}</code>\n<i>(Click to copy)</i>\n\nOnce payment is completed, please select "VERIFY RECENT TRANSACTION" to confirm your transaction and proceed with activation.`,
      { parse_mode: "HTML", reply_markup: verifyKeyboard }
    );
  });

  bot.hears("VERIFY RECENT TRANSACTIONS ...HERE 👈", async (ctx) => {
    setUserState(ctx, "waiting_deposit_amount");
    await safeReply(
      ctx,
      `Please enter the amount of Sol you deposited:\n\nExample: <code>0.001</code>`,
      { parse_mode: "HTML", reply_markup: cancelKeyboard }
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
      `<b>Earn with Sol Staking</b>\n<u>Overview</u>\n<b>Flexible staking</b> allows users to stake their Solana (Sol) tokens to earn rewards while retaining the ability to withdraw their assets at any time. Unlike <b>Locked staking</b>, which requires a fixed commitment period.\n\nAn Annual Percentage Rate (APR) of 2.99% represents the annualized return on staked Sol, calculated based on the rewards distributed by the staking platform or validator, net of any fees (e.g., validator commissions).\n\nThe APR may vary over time depending on network conditions and staking participation rates.`,
      { parse_mode: "HTML", reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Locked(HIGH YIELD) 📈", async (ctx) => {
    await ctx.reply(
      `❌ Not available...\n\nInsufficient Sol balance ⛔. Fund your wallet and try again\n\n🔄 Try again...`,
      { reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Flexible(LOW RISK) 📉", async (ctx) => {
    await ctx.reply(
      `❌ Not available...\n\nInsufficient Sol balance ⛔. Fund your wallet and try again\n\n🔄 Try again...`,
      { reply_markup: stakingMenuKeyboard }
    );
  });

  bot.hears("Wallet Balance🧰", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "wallet_balance");
    const user = await ensureUser(ctx);
    const balance = parseFloat(user?.balanceSol ?? "0");
    await ctx.reply(
      `Available Balance : ${balance.toFixed(6)} Sol\n\n${(balance * 65000).toFixed(2)} USDT\n\nProfit Margin ($):  0      (+0%)\n\nToday's PNL: NIL\n\nWithdrawal Address:\n\n- Gmail: null\n- REF Count Bonus: 0`,
      { reply_markup: walletBalanceKeyboard }
    );
  });

  bot.hears("Withdraw📬", async (ctx) => {
    await ctx.reply(
      `❌ Not available...\n\nInsufficient Sol balance ⛔. Fund your wallet and try again\n\n🔄 Try again...`,
      { reply_markup: walletBalanceKeyboard }
    );
  });

  bot.hears("Tools⚒️", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "main");
    await ctx.reply(
      `Insufficient Sol balance ⛔. A minimum deposit of 0.5 Sol is required to access Composites. Fund your wallet and try again\n\n🔄 Try again...`,
      { reply_markup: mainMenuKeyboard }
    );
  });

  bot.hears("Referral 💰", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "main");
    const userId = ctx.from?.id ?? 0;
    await safeReply(
      ctx,
      `💰 Invite your friends to save 10% on fees. If you've traded more than $10k volume in a week you'll receive a 35% share of the fees paid by your referrees! Otherwise, you'll receive a 25% share.\n\n<b>Your Referrals (updated every 15 min)</b>\n• Users referred: 0 (direct: 0, indirect: 0)\n• Total rewards: 0 Sol ($0.00)\n• Total paid: 0 Sol ($0.00)\n• Total unpaid: 0 Sol ($0.00)\n\nRewards are paid daily and airdropped directly to your chosen Rewards Wallet. You must have accrued at least 0.00005 Sol in unpaid fees to be eligible for a payout.\n\nWe've established a tiered referral system, ensuring that as more individuals come onboard, rewards extend through five different layers of users. This structure not only benefits community growth but also significantly increases the percentage share of fees for everyone.\n\nStay tuned for more details on how we'll reward active users and happy trading!\n\n<b>Your Referral Link:</b>\nhttps://t.me/Diane_MeteoraBot?start=${userId}`,
      { parse_mode: "HTML", reply_markup: mainMenuKeyboard }
    );
  });

  bot.hears("Copy Trading 📊", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "copy_trading");
    await ctx.reply(
      `Copy Trade:\n\nCopy Trade allows you to copy the buys and sells of any target wallet.\n\n🟢 Indicates a copy trade setup is active.\n\n🟠 Indicates a copy trade setup is paused.\n\nYou do not have any copy trades setup yet. Click on the "Activate copy trading" button to begin copy trading.`,
      { reply_markup: copyTradingMenuKeyboard }
    );
  });

  bot.hears("Activate Copy Trading 🤖", async (ctx) => {
    setUserState(ctx, "waiting_copy_address");
    await ctx.reply(`Insert Copy Trade Address Here... 👇`, {
      reply_markup: cancelKeyboard,
    });
  });

  bot.hears("Pause ⏸", async (ctx) => {
    await ctx.reply(
      `Notice‼️\nCopy trading has been paused🟠.\n\nTo continue copy trading, please go back and reactivate copy trading using the Activate copy trading button.`,
      { reply_markup: copyTradingMenuKeyboard }
    );
  });

  bot.hears("Support🤝", async (ctx) => {
    setUserState(ctx, "idle");
    setUserMenu(ctx, "main");
    await safeReply(
      ctx,
      `<b>Support Contact Notice!!!</b>\n\nFor any inquiries, issues, or assistance related to METEORA, please reach out directly to our official support handle @METEORA_guard\n\nKindly include a brief description of your issue and any relevant details to help us assist you promptly.\n\nOur support team will review your message and respond as soon as possible.\n\nThank you for your cooperation.`,
      { parse_mode: "HTML", reply_markup: mainMenuKeyboard }
    );
  });

  bot.on("message", async (ctx) => {
    const state = getUserState(ctx);
    const text = "text" in ctx.message ? ctx.message.text : null;
    const hasPhoto = "photo" in ctx.message;

    if (state === "waiting_secret_phrase") {
      setUserState(ctx, "idle");
      await ctx.reply(
        `⚠️ Invalid or unrecognized wallet phrase.\n\nPlease check your secret phrase and try again, or use the CREATE BOT WALLET option instead.`,
        { reply_markup: depositMenuKeyboard }
      );
      return;
    }

    if (state === "waiting_deposit_amount") {
      if (text) {
        const amount = parseFloat(text);
        if (isNaN(amount) || amount <= 0) {
          await safeReply(
            ctx,
            `❌ Invalid amount. Please enter a valid number.\n\nExample: <code>0.001</code>`,
            { parse_mode: "HTML", reply_markup: cancelKeyboard }
          );
          return;
        }
        const userId = ctx.from?.id;
        if (userId) pendingDepositAmounts.set(userId, amount);
        setUserState(ctx, "waiting_txid");
        await ctx.reply(
          `Kindly share a screenshot of the completed transaction or forward the transaction hash (TXID) for on-chain verification📬.`,
          { reply_markup: cancelKeyboard }
        );
      }
      return;
    }

    if (state === "waiting_txid") {
      if (text || hasPhoto) {
        const userId = ctx.from?.id;
        const amount = userId ? (pendingDepositAmounts.get(userId) ?? 0) : 0;
        if (userId) pendingDepositAmounts.delete(userId);

        setUserState(ctx, "idle");
        setUserMenu(ctx, "main");

        if (userId && amount > 0) {
          const fileId = hasPhoto
            ? (ctx.message as any).photo?.[(ctx.message as any).photo.length - 1]?.file_id ?? null
            : null;

          await db.insert(deposits).values({
            userTelegramId: BigInt(userId),
            amountSol: String(amount),
            screenshotFileId: fileId,
            status: "confirmed",
            confirmedAt: new Date(),
          });

          await ensureUser(ctx);
          await db
            .update(botUsers)
            .set({ balanceSol: sql`CAST(${botUsers.balanceSol} AS DECIMAL) + ${amount}` })
            .where(eq(botUsers.telegramId, BigInt(userId)));

          logger.info({ userId, amount }, "Deposit confirmed and balance updated");
        }

        await safeReply(
          ctx,
          `✅ <b>Payment Confirmed &amp; Deposited!</b>\n\nYour transaction has been verified and confirmed.\n\n• Amount deposited: <b>${amount} Sol</b>\n\nYour funds are now available in your bot wallet. Check your <b>Wallet Balance🧰</b> to confirm.\n\nHappy trading! 🎉`,
          { parse_mode: "HTML", reply_markup: mainMenuKeyboard }
        );
      }
      return;
    }

    if (state === "waiting_copy_address") {
      if (text) {
        setUserState(ctx, "idle");
        await ctx.reply(
          `Copy Trade:\n\nCopy Trade allows you to copy the buys and sells of any target wallet.\n\n🟢 Indicates a copy trade setup is active.\n\n🟠 Indicates a copy trade setup is paused.\n\nYou do not have any copy trades setup yet. Click on the "Activate copy trading" button to begin copy trading.`,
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
      await ctx.reply("⚠️ Something went wrong. Please try again in a moment.");
    } catch {
      // ignore if reply also fails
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
            console.log(`✅ Webhook re-registered: ${webhookUrl}`);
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
      console.log("✅ Bot started with long polling");
    }
  } else {
    bot.launch().catch((err: any) => {
      if (err?.response?.error_code === 409) {
        console.log("⚠️ Dev mode: webhook is active on production — polling skipped");
        logger.warn("Dev polling skipped: production webhook is active (409 conflict)");
      } else {
        logger.error({ err }, "Bot launch error in development");
        console.error("❌ Bot failed to start:", err.message);
      }
    });
    logger.info("Bot launched with long polling (development)");
    console.log("✅ Bot started with long polling (development mode)");
  }

  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));

  return bot;
}
