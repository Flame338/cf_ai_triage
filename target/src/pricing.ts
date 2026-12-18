export interface PricingConfig {
	currency: string;
	discount: number;
	promoDiscountPct?: number;
	prices: Record<string, number>;
}

export interface CachedPrice {
	currency: string;
	discount: number;
	promoDiscountPct?: number;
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

export const CORRUPT_CACHE_PAYLOAD = '{"currency":"USD","discount":15,"unit":';

export const RELEASES: Record<number, object> = {
	1: { currency: "USD", discount: 15, prices: PRICES },
	2: { currency: "USD", discount: "15%", prices: PRICES },
	3: { currency: "USD", discount: 15, promoDiscountPct: 110, prices: PRICES },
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
	const promoDiscountPct = "promoDiscountPct" in parsed && parsed.promoDiscountPct !== undefined ? parsed.promoDiscountPct : 0;
	const unit = "unit" in parsed ? parsed.unit : undefined;
	if (
		typeof currency !== "string" ||
		typeof discount !== "number" ||
		!Number.isFinite(discount) ||
		typeof promoDiscountPct !== "number" ||
		!Number.isFinite(promoDiscountPct) ||
		typeof unit !== "number" ||
		!Number.isFinite(unit)
	) {
		throw new SyntaxError(`corrupt price_cache entry for ${sku}: invalid price fields`);
	}
	return promoDiscountPct === 0 ? { currency, discount, unit } : { currency, discount, promoDiscountPct, unit };
}

export function serializeCachedPrice(config: PricingConfig, sku: string): string | null {
	const unit = config.prices[sku];
	const promoDiscountPct = config.promoDiscountPct ?? 0;
	if (
		typeof config.currency !== "string" ||
		typeof config.discount !== "number" ||
		!Number.isFinite(config.discount) ||
		typeof promoDiscountPct !== "number" ||
		!Number.isFinite(promoDiscountPct) ||
		typeof unit !== "number" ||
		!Number.isFinite(unit)
	) {
		return null;
	}
	return JSON.stringify(promoDiscountPct === 0 ? { currency: config.currency, discount: config.discount, unit } : { currency: config.currency, discount: config.discount, promoDiscountPct, unit });
}

export function validatePricingInputs(config: PricingConfig | null, cached: CachedPrice | null, sku: string, qty: number): boolean {
	if (!Number.isInteger(qty) || qty < 1) return false;
	if (cached !== null) return true;
	if (config === null || config.prices[sku] === undefined) return false;
	config.discount.toFixed(2);
	return true;
}

export function quoteFromCache(cached: CachedPrice, sku: string, qty: number, discountOverride?: number, fallback = false): Quote | null {
	if (!Number.isInteger(qty) || qty < 1) return null;
	const subtotal = cached.unit * qty;
	const promo = cached.promoDiscountPct ?? 0;
	const rate = (discountOverride ?? cached.discount) + promo;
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
	const promo = config.promoDiscountPct ?? 0;
	const rate = (discountOverride ?? config.discount) + promo;
	const result: Quote = {
		sku,
		qty,
		currency: config.currency,
		subtotal: subtotal.toFixed(2),
		discount: `${rate.toFixed(2)}%`,
		total: (subtotal * (1 - rate / 100)).toFixed(2),
	};
	if (fallback) result.fallback = true;
	return result;
}
