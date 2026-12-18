// Characters XML 1.0 does not allow anywhere in a document, escaped or not:
// the C0 controls other than tab, newline and carriage return, the two
// non-characters U+FFFE/U+FFFF, and an unpaired surrogate. One of them in a
// post would make the whole feed unparseable, so they are dropped.
const INVALID_XML_CHARACTERS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export const stripInvalidXmlCharacters = (value: string): string =>
  value.replace(INVALID_XML_CHARACTERS, '')

/**
 * Text for an XML element body or attribute value, with XML's five predefined
 * entities. `&` must be replaced first.
 */
export const escapeXml = (value: string): string =>
  stripInvalidXmlCharacters(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

/**
 * A CDATA section holding `value` verbatim. A `]]>` inside it would end the
 * section early, so it is split across two sections.
 */
export const cdata = (value: string): string =>
  `<![CDATA[${stripInvalidXmlCharacters(value).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`

/** RFC 822 date, as RSS 2.0 requires (`Wed, 18 Dec 2026 10:00:00 GMT`). */
export const toRfc822Date = (epochMs: number): string =>
  new Date(epochMs).toUTCString()
