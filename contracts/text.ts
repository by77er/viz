/**
 * Text written outside viz: what an application calls itself, what telemetry and dashboards say.
 *
 * Characters that show as nothing, or that change how the characters beside them are drawn: control characters; what Unicode
 * itself calls default ignorable (the soft hyphen, zero-width characters, direction marks and overrides, the Hangul fillers,
 * variation selectors, tag characters and the rest); the interlinear annotation marks; the object replacement character, which stands for something that is not there; and half a character (a lone surrogate). A
 * text made of them looks empty, and one that holds some looks equal to another text that it does not equal.
 *
 * Whoever shows such a text takes them out first, all of them and the same ones everywhere: control from an application's name,
 * which a person reads before approving it, and mcp from everything an agent is given to read. What stands in their place is for
 * each to say (control: a space; mcp: U+FFFD, so that the agent sees that something was there). Line breaks and the tab are among
 * them: who wants to keep those as something else replaces them before. In a name that a person gives (a key's, a dashboard's
 * owner) control refuses them instead, but for the sixteen variation selectors that signs are written with (U+FE00 to U+FE0F).
 *
 * The source of one character class, for a regular expression with the `u` flag.
 */
export const INVISIBLE_CLASS = String.raw`[\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\u{FFF9}-\u{FFFC}]`

/** Marks that look like the ones `quoted` puts around a text, so that none inside it can seem to end it. An apostrophe is not one. */
const QUOTES = /["\u{201C}-\u{201F}\u{2039}\u{203A}\u{AB}\u{BB}\u{275D}\u{275E}\u{2760}\u{275F}\u{2E42}\u{301D}-\u{301F}\u{FF02}\u{2033}\u{2036}\u{2BA}\u{2EE}]/gu

/**
 * Somebody else's words for themselves, as a person is shown them: between quotation marks, with none of its own inside. An
 * application's name on the approval page and in its text form (D107): what stands between the marks is theirs, what stands outside is viz's.
 */
export const quoted = (text: string): string => `\u201C${unquoted(text)}\u201D`
/** The same without the marks around it. */
export const unquoted = (text: string): string => text.replace(QUOTES, ' ').replace(/ {2,}/g, ' ').trim()
