export const SEARCH_KEY = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘K" : "Ctrl K";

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
