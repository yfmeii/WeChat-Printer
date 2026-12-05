import crypto from 'node:crypto';
import type { Credentials } from './store.ts';

export const VERIFICATION_TTL_MS = 10 * 60 * 1000;
const MAX_CONFIRM_ATTEMPTS = 5;
const ISSUE_COOLDOWN_MS = 60 * 1000;

export type VerificationIntent =
  | {
    purpose: 'register';
    payload: { credentials: Credentials; name: string; existingDeviceId: string | null };
  }
  | {
    purpose: 'update_credentials';
    payload: {
      deviceId: string;
      credentials: Credentials;
      requestedBy: { keyId: string; keyName: string; keyPrefix: string };
    };
  };

type PendingVerification = VerificationIntent & {
  id: string;
  sn: string;
  codeHash: Buffer;
  expiresAt: number;
  attemptsRemaining: number;
  printed: boolean;
};

export type VerificationErrorCode = 'rate_limited' | 'verification_not_found' | 'too_many_attempts' | 'invalid_code';

export class VerificationError extends Error {
  readonly code: VerificationErrorCode;
  readonly details: Record<string, number>;

  constructor(code: VerificationErrorCode, message: string, details: Record<string, number> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

function hashCode(verificationId: string, code: string) {
  return crypto.createHash('sha256').update(`${verificationId}:${code}`).digest();
}

function generateSixDigitCode() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** In-memory, single-use codes with a per-printer cooldown and a limit on confirmation attempts. */
export function createVerificationRegistry({
  now = Date.now,
  ttlMs = VERIFICATION_TTL_MS,
  maxAttempts = MAX_CONFIRM_ATTEMPTS,
  cooldownMs = ISSUE_COOLDOWN_MS,
}: { now?: () => number; ttlMs?: number; maxAttempts?: number; cooldownMs?: number } = {}) {
  const pendingVerifications = new Map<string, PendingVerification>();
  const lastIssueBySn = new Map<string, { verificationId: string; issuedAt: number }>();

  function removeExpired() {
    const currentTime = now();
    for (const [verificationId, verification] of pendingVerifications) {
      if (verification.expiresAt <= currentTime) pendingVerifications.delete(verificationId);
    }
    for (const [sn, { issuedAt }] of lastIssueBySn) {
      if (issuedAt + cooldownMs <= currentTime) lastIssueBySn.delete(sn);
    }
  }

  function assertCanIssue(sn: string) {
    removeExpired();
    const lastIssue = lastIssueBySn.get(sn);
    if (!lastIssue) return;
    const retryAfterSeconds = Math.ceil((lastIssue.issuedAt + cooldownMs - now()) / 1000);
    throw new VerificationError('rate_limited', `验证码发送过于频繁，请 ${retryAfterSeconds} 秒后重试。`, { retryAfterSeconds });
  }

  /** Reserves the cooldown slot before printing; only printed codes can be confirmed. */
  function issue(input: { sn: string } & VerificationIntent) {
    assertCanIssue(input.sn);
    const verificationId = `ver_${crypto.randomBytes(9).toString('hex')}`;
    const code = generateSixDigitCode();
    const issuedAt = now();
    const expiresAt = issuedAt + ttlMs;
    pendingVerifications.set(verificationId, {
      ...input,
      id: verificationId,
      codeHash: hashCode(verificationId, code),
      expiresAt,
      attemptsRemaining: maxAttempts,
      printed: false,
    });
    lastIssueBySn.set(input.sn, { verificationId, issuedAt });
    return { verificationId, code, expiresAt };
  }

  function getPendingVerification(verificationId: string) {
    removeExpired();
    const verification = pendingVerifications.get(verificationId);
    if (!verification) throw new VerificationError('verification_not_found', '验证码已失效，请重新发送。');
    return verification;
  }

  function markPrinted(verificationId: string) {
    getPendingVerification(verificationId).printed = true;
  }

  /** A failed print releases only its own reservation, not a later code's cooldown. */
  function cancel(verificationId: string) {
    const verification = pendingVerifications.get(verificationId);
    if (!verification) return;
    pendingVerifications.delete(verificationId);
    if (lastIssueBySn.get(verification.sn)?.verificationId === verificationId) lastIssueBySn.delete(verification.sn);
  }

  function invalidateForSn(sn: string) {
    for (const [verificationId, verification] of pendingVerifications) {
      if (verification.sn === sn) pendingVerifications.delete(verificationId);
    }
  }

  function confirm(verificationId: string, code: unknown): PendingVerification {
    const verification = getPendingVerification(verificationId);
    if (!verification.printed) throw new VerificationError('verification_not_found', '验证码尚未打印完成，请稍后再试。');
    const normalizedCode = typeof code === 'string' || typeof code === 'number' ? String(code).replace(/\s+/g, '') : '';
    const matches = /^\d{6}$/.test(normalizedCode)
      && crypto.timingSafeEqual(hashCode(verificationId, normalizedCode), verification.codeHash);
    if (!matches) {
      verification.attemptsRemaining -= 1;
      if (verification.attemptsRemaining <= 0) {
        pendingVerifications.delete(verificationId);
        throw new VerificationError('too_many_attempts', '验证码错误次数过多，请重新发送。');
      }
      throw new VerificationError('invalid_code', `验证码不正确，还可尝试 ${verification.attemptsRemaining} 次。`, { attemptsRemaining: verification.attemptsRemaining });
    }
    pendingVerifications.delete(verificationId);
    return verification;
  }

  return { issue, markPrinted, cancel, confirm, invalidateForSn };
}

export type VerificationRegistry = ReturnType<typeof createVerificationRegistry>;
