// Server-side configuration (used by the web app, the worker and scripts). Never import from client components.
function opt(name: string, fallback = ""): string {
  return process.env[name]?.trim() || fallback;
}

export const env = {
  get DATABASE_URL() { return opt("DATABASE_URL"); },
  get APP_URL() { return opt("APP_URL", "http://localhost:3000").replace(/\/$/, ""); },
  get ENCRYPTION_KEY() { return opt("ENCRYPTION_KEY"); },
  get ALLOW_SIGNUP() { return opt("ALLOW_SIGNUP", "first-user-only"); }, // first-user-only | true | false
  get EMBEDDED_WORKER() { return opt("EMBEDDED_WORKER", "true") === "true"; },
  get NODE_ENV() { return opt("NODE_ENV", "development"); },
  // Optional server-wide fallbacks. Users can also save their own keys on the Integrations page.
  get ANTHROPIC_API_KEY() { return opt("ANTHROPIC_API_KEY"); },
  get TAVILY_API_KEY() { return opt("TAVILY_API_KEY"); },
  get BRAVE_API_KEY() { return opt("BRAVE_API_KEY"); },
  get GOOGLE_CLIENT_ID() { return opt("GOOGLE_CLIENT_ID"); },
  get GOOGLE_CLIENT_SECRET() { return opt("GOOGLE_CLIENT_SECRET"); },
  get WHATSAPP_APP_SECRET() { return opt("WHATSAPP_APP_SECRET"); },
  get WHATSAPP_VERIFY_TOKEN() { return opt("WHATSAPP_VERIFY_TOKEN"); },
  get CRON_SECRET() { return opt("CRON_SECRET"); },
};

export const TIMEZONE = "Africa/Lagos";
