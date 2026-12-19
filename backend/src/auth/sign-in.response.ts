import type { Response } from 'express';
import { respondWithSession } from './session.cookie';
import type { SignInOutcome } from './sign-in.service';

/**
 * A finished sign-in answers exactly like before (session payload + refresh cookie), plus
 * one-time recovery codes after a first enrolment. Any other step answers `{ step, challenge, … }`.
 */
export function respondWithOutcome(res: Response, outcome: SignInOutcome) {
  switch (outcome.kind) {
    case 'session': {
      const payload = respondWithSession(res, outcome.session);
      return outcome.recoveryCodes ? { ...payload, recoveryCodes: outcome.recoveryCodes } : payload;
    }
    case 'mfa':
      return { step: 'mfa' as const, challenge: outcome.challenge, methods: outcome.methods, passkey: outcome.passkey };
    case 'enroll':
      return { step: 'enroll' as const, challenge: outcome.challenge };
    case 'workspace':
      return { step: 'workspace' as const, challenge: outcome.challenge, workspaces: outcome.workspaces };
  }
}
