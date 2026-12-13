let sequence = 0;

export function turnstileToken(action) {
  sequence += 1;
  return `test-${sequence}-${action}`;
}

export function resetTurnstileTokens() {
  sequence = 0;
}
