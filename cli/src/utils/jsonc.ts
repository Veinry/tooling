import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

export interface JsoncParseIssue {
  message: string;
  line: number;
  column: number;
}

export interface JsoncParseResult<T = unknown> {
  ok: boolean;
  data?: T;
  errors: JsoncParseIssue[];
}

function offsetToLineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastLineStart = 0;
  const clamped = Math.max(0, Math.min(offset, text.length));
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastLineStart = i + 1;
    }
  }
  return {
    line,
    column: clamped - lastLineStart + 1,
  };
}

export function parseJsonc<T = unknown>(
  raw: string,
  opts: { allowComments?: boolean; allowTrailingComma?: boolean } = {}
): JsoncParseResult<T> {
  const parseErrors: ParseError[] = [];
  const data = parse(raw, parseErrors, {
    allowTrailingComma: opts.allowTrailingComma ?? false,
    disallowComments: opts.allowComments === false,
  }) as T;

  if (parseErrors.length > 0) {
    return {
      ok: false,
      errors: parseErrors.map((err) => {
        const pos = offsetToLineColumn(raw, err.offset);
        return {
          message: printParseErrorCode(err.error),
          line: pos.line,
          column: pos.column,
        };
      }),
    };
  }

  return {
    ok: true,
    data,
    errors: [],
  };
}
