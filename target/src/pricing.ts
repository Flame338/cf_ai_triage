export interface PricingConfig {
	currency: string;
	/** A percentage off the subtotal. */
	discount: number;
	prices: Record<string, number>;
}

export interface Quote {
	sku: string;
	qty: number;
	currency: string;
	subtotal: string;
	discount: string;
	total: string;
}

const PRICES = { "sku-tee": 24, "sku-mug": 14.5, "sku-cap": 19, "sku-pin": 4.25 };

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

export function quote(config: PricingConfig, sku: string, qty: number): Quote | null {
	const unit = config.prices[sku];
	if (unit === undefined || !Number.isInteger(qty) || qty < 1) return null;
	const subtotal = unit * qty;
	return {
		sku,
		qty,
		currency: config.currency,
		subtotal: subtotal.toFixed(2),
		discount: `${config.discount.toFixed(2)}%`,
		total: (subtotal * (1 - config.discount / 100)).toFixed(2),
	};
}
