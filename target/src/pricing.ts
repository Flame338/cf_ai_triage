export interface PricingConfig {
	currency: string;
	/** A percentage off the subtotal. */
	discount: number;
	prices: Record<string, number>;
}

export interface CachedPrice {
	currency: string;
	discount: number;
	unit: number;
}

export interface Quote {
	sku: string;
	qty: number;
	currency: string;
	subtotal: string;
	discount: string;
	total: string;
	fallback?: true;
}

export const FALLBACK_DISCOUNT = 0;

const PRICES = { "sku-tee": 24, "sku-mug": 14.5, "sku-cap": 19, "sku-pin": 4.25 };

/** Truncated JSON persisted into `price_cache` by the cache-poisoning fault so deserialization fails for real. */
export const CORRUPT_CACHE_PAYLOAD = '{"currency":"USD","discount":15,"unit":';

/**
 * Config releases as an operator pushes them. v2 types the discount the way a person would, as "15%",
 * and nothing checks the push, so the pricing code reads a string where it expects a number.
 */
export const RELEASES: Record<number, object> = {
	1: { currency: "USD", discount: 15, prices: PRICES },
	2: { currency: "USD", discount: "15%", prices: PRICES },
};

export function trustPushedConfig(raw: string): PricingConfig {
	return JSON.parse(raw);
}

export function parseCachedPrice(sku: string, raw: string): CachedPrice {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new SyntaxError(`corrupt price_cache entry for ${sku}: ${detail}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new SyntaxError(`corrupt price_cache entry for ${sku}: expected JSON object`);
	}
	const currency = "currency" in parsed ? parsed.currency : undefined;
	const discount = "discount" in parsed ? parsed.discount : undefined;
	const unit = "unit" in parsed ? parsed.unit : undefined;
	if (typeof currency !== "string" || typeof discount !== "number" || !Number.isFinite(discount) || typeof unit !== "number" || !Number.isFinite(unit)) {
		throw new SyntaxError(`corrupt price_cache entry for ${sku}: invalid price fields`);
	}
	return { currency, discount, unit };
}

export function serializeCachedPrice(config: PricingConfig, sku: string): string | null {
	const unit = config.prices[sku];
	if (typeof config.currency !== "string" || typeof config.discount !== "number" || !Number.isFinite(config.discount) || typeof unit !== "number" || !Number.isFinite(unit)) {
		return null;
	}
	return JSON.stringify({ currency: config.currency, discount: config.discount, unit });
}

export function quoteFromCache(cached: CachedPrice, sku: string, qty: number, discountOverride?: number, fallback = false): Quote | null {
	if (!Number.isInteger(qty) || qty < 1) return null;
	const subtotal = cached.unit * qty;
	const rate = discountOverride ?? cached.discount;
	const result: Quote = {
		sku,
		qty,
		currency: cached.currency,
		subtotal: subtotal.toFixed(2),
		discount: `${rate.toFixed(2)}%`,
		total: (subtotal * (1 - rate / 100)).toFixed(2),
	};
	if (fallback) result.fallback = true;
	return result;
}

export function quote(config: PricingConfig, sku: string, qty: number, discountOverride?: number, fallback = false): Quote | null {
	const unit = config.prices[sku];
	if (unit === undefined || !Number.isInteger(qty) || qty < 1) return null;
	const subtotal = unit * qty;
	// Evaluate config.discount.toFixed so a bad config push (string discount in v2) still fails deterministically.
	const configured = config.discount.toFixed(2);
	const rate = discountOverride ?? config.discount;
	const result: Quote = {
		sku,
		qty,
		currency: config.currency,
		subtotal: subtotal.toFixed(2),
		discount: discountOverride === undefined ? `${configured}%` : `${rate.toFixed(2)}%`,
		total: (subtotal * (1 - rate / 100)).toFixed(2),
	};
	if (fallback) result.fallback = true;
	return result;
}
