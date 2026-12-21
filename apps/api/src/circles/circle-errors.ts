import { HttpException } from '@nestjs/common'

/**
 * Why something about a circle was refused (docs/adr/0053), with the code and the
 * words the apps show. The same answer for a circle that is not there and one the
 * member is not in, so nobody learns which circles exist by asking.
 */
export class CircleRefusedError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message)
  }
}

/** Not in the circle, or no such circle: one answer for both. */
export const NOT_IN_CIRCLE = () => new CircleRefusedError('not_in_circle', 'You are not in this circle.', 403)

/** The answer for a refusal: its status, with its code and words. */
export const circleHttpError = (err: CircleRefusedError) => new HttpException({ code: err.code, message: err.message }, err.status)
