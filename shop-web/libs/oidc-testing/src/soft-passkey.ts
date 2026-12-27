// A software passkey (WebAuthn authenticator) for tests: Task 3 of phase 4 fills it in, for admin passkey
// enrolment and confirmation. Until then it only says so.
export type SoftPasskey = never;

/** Not built yet: the admin passkeys come with phase 4's Task 3. */
export function softPasskey(): SoftPasskey {
  throw new Error('softPasskey is not built yet (phase 4, Task 3)');
}
