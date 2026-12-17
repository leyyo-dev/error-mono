/** One frame of a stack, as the `    at ...` line of V8 says it. */
export interface StackFrame {
  /** The function, with its class (`InvoiceController.broken`); missing for a top-level frame. */
  readonly function?: string;
  /** The file or URL (`file:///app/dist/main.js`, `node:internal/...`); missing for `native`. */
  readonly file?: string;
  /** The line, from 1. */
  readonly line?: number;
  /** The column, from 1. */
  readonly column?: number;
  /** Whether the frame is of Node.js itself (`node:...`) or of a dependency (`node_modules`). */
  readonly isLibrary: boolean;
}

/**
 * Reads the frames of a stack (the `    at ...` lines of `ErrorReport.stack`) for the drivers whose
 * tracker takes frames as fields (Elastic APM, Airbrake, Exceptionless); the Sentry driver uses
 * the parser of its SDK.
 */
export interface StackFrames {
  /** The frames of `stack`, the innermost first; lines of another form are skipped. */
  parse(stack: string | undefined): StackFrame[];
}

/** `    at fn (file:line:col)`, `    at file:line:col`, `    at async fn (...)`. */
const FRAME = /^\s*at (?:async )?(?:(.*?) \((.*)\)|(.*))$/;
/** `file:line:col` or `file:line`. */
const LOCATION = /^(.*?):(\d+)(?::(\d+))?$/;

class StackFramesImpl implements StackFrames {
  parse(stack: string | undefined): StackFrame[] {
    if (stack === undefined) {
      return [];
    }
    return stack
      .split('\n')
      .map((line) => this._frameOf(line))
      .filter((f) => f !== undefined);
  }

  /** The frame of one line; `undefined` for a line of another form. */
  private _frameOf(line: string): StackFrame | undefined {
    const match = FRAME.exec(line);
    if (match === null) {
      return undefined;
    }
    const fn = match[1];
    const where = match[2] ?? match[3] ?? '';
    const location = LOCATION.exec(where);
    // Without a location the frame is of the runtime: `native`, `index 0` of `Promise.all`.
    const file = location?.[1];
    const lineNo = location?.[2];
    const column = location?.[3];
    return {
      ...(fn === undefined || fn === '' ? {} : { function: fn }),
      ...(file === undefined || file === '' ? {} : { file }),
      ...(lineNo === undefined ? {} : { line: Number(lineNo) }),
      ...(column === undefined ? {} : { column: Number(column) }),
      isLibrary: file === undefined || file.startsWith('node:') || file.includes('/node_modules/'),
    };
  }
}

/** The stack reader of the drivers. */
export const stackFrames: StackFrames = new StackFramesImpl();
