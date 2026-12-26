/** An expected failure, worded for the person or agent who has to act on it. */
export class AppError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) { super(message) }
}
