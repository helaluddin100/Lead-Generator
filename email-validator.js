/**
 * Email validation for collected leads.
 * Loaded as a content script before leads.*.js, which uses `LeadEmailValidator`.
 *
 * An email gets one of three statuses:
 *   valid       format is correct and the domain has a mail server (MX record)
 *   invalid     bad format, placeholder/asset address, or no mail server
 *   unverified  the DNS check itself failed, so we do not know
 *
 * This cannot prove that the individual mailbox exists.
 */
(function (root) {
  "use strict";

  const STORAGE_KEY = "leadEmailMode";
  const DEFAULT_MODE = "valid"; // "valid" = only valid emails, "all" = valid + invalid

  const LOCAL_PART = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
  const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+(?!\d+$)[a-z0-9-]{2,63}$/;
  // Strings such as "logo@2x.png" look like emails when scraped from HTML.
  const ASSET = /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js|woff2?)$/;
  const PLACEHOLDER = /(^|\.)(example\.(com|org|net)|domain\.com|yourdomain\.com|sentry\.io|wixpress\.com)$/;

  const domainCache = new Map();

  function clean(raw) {
    let email = String(raw == null ? "" : raw).trim().replace(/^mailto:/i, "").split("?")[0];
    try {
      email = decodeURIComponent(email);
    } catch (e) {
      // Not URL-encoded; keep as is.
    }
    return email.trim();
  }

  function toAsciiDomain(domain) {
    if (/^[\x00-\x7f]*$/.test(domain)) return domain.toLowerCase();
    try {
      return new URL("http://" + domain).hostname;
    } catch (e) {
      return "";
    }
  }

  /** Returns the reason the address is unusable, or "" when the format is fine. */
  function formatProblem(email) {
    const at = email.lastIndexOf("@");
    const local = email.slice(0, at);
    const domain = toAsciiDomain(email.slice(at + 1));
    if (at < 1 || email.length > 254 || local.length > 64) return "format";
    if (!LOCAL_PART.test(local) || !DOMAIN.test(domain)) return "format";
    if (ASSET.test(domain)) return "not an email";
    if (PLACEHOLDER.test(domain)) return "placeholder";
    return "";
  }

  function askBackground(domain) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "MX_LOOKUP_DOMAIN", domain }, (res) => {
          if (chrome.runtime.lastError || !res || !res.ok) resolve(null);
          else resolve(res.hasMx === true);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  /** true = has mail server, false = has none, null = could not check. */
  function hasMailServer(domain) {
    if (!domainCache.has(domain)) {
      const lookup = askBackground(domain)
        .then((result) => (result === null ? askBackground(domain) : result))
        .then((result) => {
          if (result === null) domainCache.delete(domain); // allow a later retry
          return result;
        });
      domainCache.set(domain, lookup);
    }
    return domainCache.get(domain);
  }

  async function check(email) {
    const problem = formatProblem(email);
    if (problem) return { email, status: "invalid", reason: problem };
    const mx = await hasMailServer(toAsciiDomain(email.slice(email.lastIndexOf("@") + 1)));
    if (mx === null) return { email, status: "unverified", reason: "DNS check failed" };
    return mx ? { email, status: "valid", reason: "" } : { email, status: "invalid", reason: "no mail server" };
  }

  function validateList(rawEmails) {
    const unique = new Map();
    for (const raw of rawEmails || []) {
      const email = clean(raw);
      if (email && !unique.has(email.toLowerCase())) unique.set(email.toLowerCase(), email);
    }
    return Promise.all([...unique.values()].map(check));
  }

  const emailText = (results) => results.map((r) => r.email).join("; ");
  const statusText = (results) =>
    results.map((r) => `${r.email}: ${r.status}${r.reason ? ` (${r.reason})` : ""}`).join(" | ");

  const validOf = (lead) => (lead.emailChecks || []).filter((r) => r.status === "valid");

  /** Leads to export for a mode. Never changes the collected leads. */
  function selectLeads(leads, mode) {
    if (mode !== "valid") return leads.slice();
    return leads
      .filter((lead) => validOf(lead).length > 0)
      .map((lead) => ({
        ...lead,
        Email: emailText(validOf(lead)),
        "Email validation": statusText(validOf(lead)),
      }));
  }

  function summary(leads) {
    const count = { valid: 0, invalid: 0, unverified: 0 };
    for (const lead of leads) for (const r of lead.emailChecks || []) count[r.status]++;
    return `Emails: ${count.valid} valid, ${count.invalid} invalid, ${count.unverified} unverified`;
  }

  async function loadMode() {
    try {
      const saved = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
      return saved === "all" || saved === "valid" ? saved : DEFAULT_MODE;
    } catch (e) {
      return DEFAULT_MODE;
    }
  }

  async function saveMode(mode) {
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: mode });
    } catch (e) {
      console.error("Could not save email mode", e);
    }
  }

  root.LeadEmailValidator = {
    DEFAULT_MODE, validateList, emailText, statusText, selectLeads, summary, loadMode, saveMode,
  };
})(globalThis);
