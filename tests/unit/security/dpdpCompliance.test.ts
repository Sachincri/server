import {
  buildAnonymizedPhone,
  isMarketingChannelAllowed,
} from "../../../src/utils/privacyHelpers";
import { toPublicSettings } from "../../../src/controllers/settings.controller";

describe("India DPDP compliance helpers", () => {
  describe("isMarketingChannelAllowed", () => {
    it("strictly excludes deactivated or anonymized accounts across all channels", () => {
      const deactivated = {
        active: false,
        email: "user@example.com",
        phone: "9876543210",
        pushToken: "ExpoPushToken[abc]",
        consentPreferences: {
          emailMarketing: true,
          whatsappMarketing: true,
          marketing: true,
        },
      };
      const anonymized = {
        active: true,
        isAnonymized: true,
        email: "deleted@anonymized.invalid",
        phone: "0123456789",
        pushToken: "ExpoPushToken[abc]",
        consentPreferences: {
          emailMarketing: true,
          whatsappMarketing: true,
          marketing: true,
        },
      };

      expect(isMarketingChannelAllowed(deactivated, "email")).toBe(false);
      expect(isMarketingChannelAllowed(deactivated, "whatsapp")).toBe(false);
      expect(isMarketingChannelAllowed(deactivated, "push")).toBe(false);

      expect(isMarketingChannelAllowed(anonymized, "email")).toBe(false);
      expect(isMarketingChannelAllowed(anonymized, "whatsapp")).toBe(false);
      expect(isMarketingChannelAllowed(anonymized, "push")).toBe(false);
    });

    it("excludes users whose stored consentPreferences explicitly opted out of email or whatsapp", () => {
      const emailOnlyUser = {
        active: true,
        email: "cust@example.com",
        phone: "9876543210",
        pushToken: "ExpoPushToken[xyz]",
        consentPreferences: {
          emailMarketing: true,
          whatsappMarketing: false,
          marketing: true,
        },
      };

      expect(isMarketingChannelAllowed(emailOnlyUser, "email")).toBe(true);
      expect(isMarketingChannelAllowed(emailOnlyUser, "whatsapp")).toBe(false);

      const fullyOptedOutUser = {
        active: true,
        email: "cust@example.com",
        phone: "9876543210",
        pushToken: "ExpoPushToken[xyz]",
        consentPreferences: {
          emailMarketing: false,
          whatsappMarketing: false,
          marketing: false,
        },
      };

      expect(isMarketingChannelAllowed(fullyOptedOutUser, "email")).toBe(false);
      expect(isMarketingChannelAllowed(fullyOptedOutUser, "whatsapp")).toBe(false);
      expect(isMarketingChannelAllowed(fullyOptedOutUser, "push")).toBe(false);
    });

    it("excludes users with withdrawn status in ConsentLog even if User consentPreferences is stale", () => {
      const staleUser = {
        active: true,
        email: "stale@example.com",
        phone: "9876543210",
        pushToken: "ExpoPushToken[stale]",
        consentPreferences: {
          emailMarketing: true,
          whatsappMarketing: true,
          marketing: true,
        },
      };

      const withdrawn = new Set<string>(["marketing_email", "marketing_whatsapp"]);
      expect(isMarketingChannelAllowed(staleUser, "email", withdrawn)).toBe(false);
      expect(isMarketingChannelAllowed(staleUser, "whatsapp", withdrawn)).toBe(false);
      expect(isMarketingChannelAllowed(staleUser, "push", withdrawn)).toBe(false);
    });
  });

  describe("buildAnonymizedPhone", () => {
    it("produces a valid deterministic 10-digit numeric string", () => {
      const p1 = buildAnonymizedPhone("674f1c2e9b1d4a0012345678");
      const p2 = buildAnonymizedPhone("674f1c2e9b1d4a0012345679");

      expect(p1).toMatch(/^[0-9]{10}$/);
      expect(p2).toMatch(/^[0-9]{10}$/);
      expect(p1).not.toBe(p2);
    });
  });

  describe("toPublicSettings DPDP fields", () => {
    it("exposes Grievance Officer contact fields cleanly while keeping API secrets stripped", () => {
      const pub = toPublicSettings({
        grievanceOfficerName: "Riya Sharma",
        grievanceOfficerEmail: "dpo@store.in",
        grievanceOfficerPhone: "+91 9811111111",
        dpdpPolicyVersion: "v2.0",
        brevoApiKey: "secret-key",
        whatsappToken: "wa-secret",
      });

      expect(pub.grievanceOfficerName).toBe("Riya Sharma");
      expect(pub.grievanceOfficerEmail).toBe("dpo@store.in");
      expect(pub.grievanceOfficerPhone).toBe("+91 9811111111");
      expect(pub.dpdpPolicyVersion).toBe("v2.0");
      expect(pub.showCookieBanner).toBe(false);
      expect(pub).not.toHaveProperty("brevoApiKey");
      expect(pub).not.toHaveProperty("whatsappToken");
    });

    it("reflects showCookieBanner when explicitly enabled in settings", () => {
      const enabled = toPublicSettings({ showCookieBanner: true });
      const defaulted = toPublicSettings({});
      expect(enabled.showCookieBanner).toBe(true);
      expect(defaulted.showCookieBanner).toBe(false);
    });
  });
});
