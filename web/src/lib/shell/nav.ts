const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

export const SEARCH_KEY = MAC ? "⌘K" : "Ctrl K";

export const actionKeyLabel = (key: string) => (MAC ? `⌥${key}` : `Alt ${key}`);

export function actionKeyOf(event: KeyboardEvent): string | null {
	if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
	if (event.code === "") return /^[0-9a-z/]$/i.test(event.key) ? event.key.toUpperCase() : null;
	if (event.code === "Slash") return "/";
	return /^(?:Digit|Key)(\w)$/.exec(event.code)?.[1] ?? null;
}

export interface View {
	href: string;
	num: string;
	label: string;
	kbd?: string;
}

export const VIEWS: readonly View[] = [
	{ href: "/", num: "01", label: "INCIDENT" },
	{ href: "/kedb", num: "02", label: "KEDB" },
	{ href: "/search", num: "03", label: "SEARCH", kbd: SEARCH_KEY },
	{ href: "/chat", num: "04", label: "CHAT" },
];

export function isCurrent(view: View, pathname: string): boolean {
	return view.href === "/" ? pathname === "/" || pathname === "/incident" : pathname.startsWith(view.href);
}
