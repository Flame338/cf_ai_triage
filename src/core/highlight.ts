const STOPWORDS: ReadonlySet<string> = new Set(
	"a about after an and any are as at be been before but by can could did do does for from had has have how i if in into is it its me my no not of on or our should so than that the their then there these this those to was we were what when where which who why will with would you your".split(" "),
);

export function highlightQuery(query: string): string {
	const terms = query.split(/\s+/).filter((term) => term !== "" && !STOPWORDS.has(term.toLowerCase()));
	return terms.length === 0 ? query : terms.join(" ");
}
