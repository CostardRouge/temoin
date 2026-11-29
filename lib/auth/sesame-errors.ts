// What /login says when the round trip to Sésame ends badly (?sesame=…).
// Client-safe: no import, read by the login form and lib/auth/sesame-flow.ts.
// The house's three sentences, worded once in Sésame's reference
// (SIGN_IN_MESSAGES in its src/lib/signin-button.ts, {app} = Témoin): copied,
// never reworded, so a person meets the same words in every app.
export const SESAME_ERRORS = {
  expired: "The sign-in with Sésame took too long or started in another tab. Try again.",
  refused: "Sésame did not let you into Témoin. Ask the person who runs it for access.",
  failed: "Sésame could not be reached, or its answer could not be checked. Try again in a moment.",
} as const;
export type SesameError = keyof typeof SESAME_ERRORS;
