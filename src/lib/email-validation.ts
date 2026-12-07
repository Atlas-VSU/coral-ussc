/**
 * Strict RFC-style email validation & normalization helpers.
 *
 * Intentionally stricter than naive regexes so typos that Gmail/SMTP reject
 * (such as trailing dots before `@`, e.g. `name.2005.@gmail.com`, leading dots,
 * or consecutive dots `..`) are caught early on both client and server.
 */

export function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

export function isStrictValidEmail(raw: string | null | undefined): boolean {
  const email = (raw ?? "").trim();
  if (!email || email.length > 254 || /\s/.test(email)) {
    return false;
  }

  const atIndex = email.indexOf("@");
  if (atIndex <= 0 || atIndex !== email.lastIndexOf("@")) {
    return false;
  }

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (local.length === 0 || local.length > 64) {
    return false;
  }
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }
  if (!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) {
    return false;
  }

  if (domain.length === 0 || domain.length > 253) {
    return false;
  }
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return false;
  }

  const labels = domain.split(".");
  if (labels.length < 2) {
    return false;
  }

  const tld = labels[labels.length - 1];
  if (!/^[a-zA-Z]{2,63}$/.test(tld)) {
    return false;
  }

  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith("-") ||
      label.endsWith("-") ||
      !/^[a-zA-Z0-9-]+$/.test(label)
    ) {
      return false;
    }
  }

  return true;
}

export type StoredEmailStatus = {
  hasValidEmail: boolean;
  emailIssue: "missing" | "malformed" | null;
};

export function classifyStoredEmail(raw: string | null | undefined): StoredEmailStatus {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return { hasValidEmail: false, emailIssue: "missing" };
  }
  if (!isStrictValidEmail(trimmed)) {
    return { hasValidEmail: false, emailIssue: "malformed" };
  }
  return { hasValidEmail: true, emailIssue: null };
}
