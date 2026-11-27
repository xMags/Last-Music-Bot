/**
 * An error whose message was written for the person using Discord or the
 * dashboard, so it may be shown to them as is. Any other error (Lavalink,
 * network or library failures) can name internal services or hosts, so its
 * text only goes to the logs.
 */
export class UserFacingError extends Error {}

/** Error text shown when a failure carries no user-facing message of its own. */
export const ErrorText = {
  generic: "Something went wrong. Try again.",
  trackUnplayable: "This track can't be played right now. Try another one.",
} as const;

/** The text of a {@link UserFacingError}, otherwise `fallback`. */
export function userFacingMessage(error: unknown, fallback: string = ErrorText.generic): string {
  return error instanceof UserFacingError && error.message ? error.message : fallback;
}

/** A failed API request. Its message is returned to the dashboard, so it must be user-facing. */
export class HttpError extends UserFacingError {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export class BadRequestError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

export class ConflictError extends HttpError {
  constructor(message: string) {
    super(409, message);
  }
}
