import { timingSafeEqual } from 'node:crypto'
import { UnauthorizedException } from '@nestjs/common'

/**
 * Refuses a call to an `/internal/kratos/*` endpoint that does not carry Kratos's
 * webhook secret (`KRATOS_WEBHOOK_SECRET`, sent as `x-webhook-secret`).
 */
export function assertFromKratos(given: string | undefined, secret: string): void {
  const expected = Buffer.from(secret)
  const received = Buffer.from(given ?? '')
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new UnauthorizedException()
  }
}
