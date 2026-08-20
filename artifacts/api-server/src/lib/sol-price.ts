import { logger } from "./logger";

const COINGECKO_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd";
const CACHE_TTL_MS = 60_000;

let cachedSolUsdPrice: number | null = null;
let cachedAt = 0;

type CoinGeckoResponse = {
  solana?: {
    usd?: number;
  };
};

export async function getLiveSolUsdPrice(): Promise<number> {
  const now = Date.now();
  if (cachedSolUsdPrice !== null && now - cachedAt < CACHE_TTL_MS) {
    return cachedSolUsdPrice;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);

  try {
    const response = await fetch(COINGECKO_URL, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`CoinGecko returned HTTP ${response.status}`);
    }

    const data = (await response.json()) as CoinGeckoResponse;
    const price = data.solana?.usd;
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) {
      throw new Error("CoinGecko returned an invalid SOL price");
    }

    cachedSolUsdPrice = price;
    cachedAt = Date.now();
    return price;
  } catch (err) {
    if (cachedSolUsdPrice !== null) {
      logger.warn({ err }, "SOL price request failed; using last known price");
      return cachedSolUsdPrice;
    }

    logger.error({ err }, "SOL price request failed and no cached price exists");
    return 0;
  } finally {
    clearTimeout(timeout);
  }
}