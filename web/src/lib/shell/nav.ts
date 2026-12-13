export interface View {
	href: string;
	num: string;
	label: string;
	/** A keyboard hint shown on the desktop bar. */
	kbd?: string;
}

export const VIEWS: readonly View[] = [
	{ href: "/", num: "01", label: "INCIDENT" },
	{ href: "/kedb", num: "02", label: "KEDB" },
	{ href: "/search", num: "03", label: "SEARCH", kbd: "⌘K" },
	{ href: "/chat", num: "04", label: "CHAT" },
];

export function isCurrent(view: View, pathname: string): boolean {
	return view.href === "/" ? pathname === "/" || pathname === "/incident" : pathname.startsWith(view.href);
}
