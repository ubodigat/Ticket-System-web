// Einzige Stelle, an der Passwoerter gehasht werden. Die Werte stehen ausdruecklich hier statt nur in der Voreinstellung
// der Bibliothek, damit sie nachweisbar sind und ein Update der Bibliothek sie nicht unbemerkt aendert (docs/CRYPTOGRAPHY.md).
import * as argon2 from 'argon2';

// 64 MiB, 3 Durchlaeufe, 4 Spuren: ueber der OWASP-Mindestempfehlung fuer Argon2id.
export const ARGON2_PARAMETERS = { memoryCost: 65536, timeCost: 3, parallelism: 4, hashLength: 32 } as const;

export const hashPassword = (password: string): Promise<string> => argon2.hash(password, { type: argon2.argon2id, ...ARGON2_PARAMETERS });
