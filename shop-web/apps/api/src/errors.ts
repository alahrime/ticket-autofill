// Errors of the api layer, mapped to replies in app.ts: NotFound -> 404, BadInput -> 400, TooBig -> 413, Gone -> no reply.

/** No such record (Python's KeyError for an unknown ticket id). */
export class NotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFound';
  }
}

/** Bad input found while checking a request (Python's ValueError / TypeError): 400 with the message. */
export class BadInput extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadInput';
  }
}

/** An upload over its limit (a route that takes a file): 413. Other bodies over the limit are BadInput, as in v1. */
export class TooBig extends Error {
  constructor(message = 'Request too big.') {
    super(message);
    this.name = 'TooBig';
  }
}

/** The client stopped sending (a stalled or dropped body): the request ends without a reply. */
export class Gone extends Error {
  constructor() {
    super('client gone');
    this.name = 'Gone';
  }
}

/** Our own bills: nothing is numbered until the first invoice number is confirmed (428). */
export class NotConfirmed extends Error {
  constructor(message = 'confirm the first invoice number first') {
    super(message);
    this.name = 'NotConfirmed';
  }
}

/** The ticket already has our bill: 409 with that bill's number, so the page can offer a reprint. */
export class AlreadyBilled extends Error {
  constructor(readonly invoice_no: string) {
    super(`already billed as #${invoice_no}`);
    this.name = 'AlreadyBilled';
  }
}

/** Someone else saved first (a stale version): 409 with what is stored now (`body`), so nothing is lost silently. */
export class Conflict extends Error {
  constructor(
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'Conflict';
  }
}
