/**
 * A CSS value the codecs refused. Every field is what the author needs to fix the text: the text
 * as given, the 0-based offset of the first character that could not be read, and what was expected
 * there. The plugin turns it into an authoring FlcmError at one place (flcm-error.ts), which adds the
 * spec path this module never knows.
 */
export class CssValueError extends Error {
  readonly text: string;
  readonly offset: number;
  readonly expected: string;

  constructor(text: string, offset: number, expected: string) {
    super(
      `cannot read ${JSON.stringify(text)} as CSS: expected ${expected} at character ${offset + 1}.`,
    );
    this.name = "CssValueError";
    this.text = text;
    this.offset = offset;
    this.expected = expected;
  }
}
