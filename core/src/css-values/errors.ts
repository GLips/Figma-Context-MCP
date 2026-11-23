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
  /** The field of a structured value (a paint leaf's `color`) the text came from, when there is one. */
  field?: string;

  constructor(text: string, offset: number, expected: string, message?: string) {
    super(
      message ??
        `cannot read ${JSON.stringify(text)} as CSS: expected ${expected} at character ${offset + 1}.`,
    );
    this.name = "CssValueError";
    this.text = text;
    this.offset = offset;
    this.expected = expected;
  }

  /** Runs one field's read, tagging a refusal with the field so the caller can name its path. */
  static inField<T>(field: string, read: () => T): T {
    try {
      return read();
    } catch (error) {
      if (error instanceof CssValueError) error.field ??= field;
      throw error;
    }
  }

  /** A value that is not text at all (`undefined`, a number, an object) where CSS text belongs. */
  static notText(value: unknown, expected: string): CssValueError {
    const shown = value === undefined ? "undefined" : JSON.stringify(value);
    return new CssValueError(String(shown), 0, expected, `expected ${expected}, got ${shown}.`);
  }
}
