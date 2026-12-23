export interface NormalizedPhone {
  valid: boolean;
  e164: string | null;
  national10: string | null;
  countryCode: string | null;
}

/**
 * Normalizes phone numbers for Indian mobile numbers by default (+91)
 * while still accepting explicit international E.164 numbers.
 */
export function normalizePhone(rawPhone: string, defaultCountryCode = "+91"): NormalizedPhone {
  const trimmed = rawPhone.trim();
  if (!trimmed) {
    return { valid: false, e164: null, national10: null, countryCode: null };
  }

  const hasPlus = trimmed.startsWith("+");
  const digitsOnly = trimmed.replace(/\D/g, "");

  if (!digitsOnly) {
    return { valid: false, e164: null, national10: null, countryCode: null };
  }

  if (hasPlus) {
    // Indian E.164 (+91 followed by 10-digit mobile starting 6-9)
    if (digitsOnly.startsWith("91") && digitsOnly.length === 12) {
      const nat = digitsOnly.slice(2);
      if (/^[6-9]\d{9}$/.test(nat)) {
        return {
          valid: true,
          e164: `+91${nat}`,
          national10: nat,
          countryCode: "+91",
        };
      }
      return { valid: false, e164: null, national10: null, countryCode: null };
    }

    // Other international E.164 (7 to 15 digits)
    if (digitsOnly.length >= 7 && digitsOnly.length <= 15) {
      return {
        valid: true,
        e164: `+${digitsOnly}`,
        national10: digitsOnly.length >= 10 ? digitsOnly.slice(-10) : digitsOnly,
        countryCode: `+${digitsOnly.slice(0, Math.max(1, digitsOnly.length - 10))}`,
      };
    }

    return { valid: false, e164: null, national10: null, countryCode: null };
  }

  // No leading '+': handle common Indian formats (09876543210, 919876543210, 9876543210)
  let national = digitsOnly;
  if (national.length === 11 && national.startsWith("0")) {
    national = national.slice(1);
  } else if (national.length === 12 && national.startsWith("91")) {
    national = national.slice(2);
  }

  if (defaultCountryCode === "+91") {
    if (/^[6-9]\d{9}$/.test(national)) {
      return {
        valid: true,
        e164: `+91${national}`,
        national10: national,
        countryCode: "+91",
      };
    }
    return { valid: false, e164: null, national10: null, countryCode: null };
  }

  if (digitsOnly.length >= 7 && digitsOnly.length <= 15) {
    return {
      valid: true,
      e164: `${defaultCountryCode}${digitsOnly}`,
      national10: digitsOnly.slice(-10),
      countryCode: defaultCountryCode,
    };
  }

  return { valid: false, e164: null, national10: null, countryCode: null };
}
