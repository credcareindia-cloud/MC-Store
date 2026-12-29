export const PHONE_SIGNUP_ENABLED: boolean = false;

export const EMAIL_SIGNUP_MESSAGE = "Please sign up with your email address.";

export function isValidSignupEmail(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= 255 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
