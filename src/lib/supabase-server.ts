import { createClient } from '@supabase/supabase-js';

// Polyfill DummyWebSocket for Node.js 20 serverless environment
if (typeof window === 'undefined' && !globalThis.WebSocket) {
  class DummyWebSocket {
    constructor() {}
    addEventListener() {}
    removeEventListener() {}
    close() {}
  }
  (globalThis as any).WebSocket = DummyWebSocket;
}

const strictEnvChecks = process.env.STRICT_ENV_CHECKS === 'true';

if (strictEnvChecks && (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)) {
  throw new Error(
    '[SECURITY] NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required when STRICT_ENV_CHECKS=true.'
  );
}

const publicSupabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://ndhlvkqswysexrdurlrk.supabase.co';
const supabaseUrl = process.env.SUPABASE_INTERNAL_URL || publicSupabaseUrl;

export function getPublicSupabaseUrl(): string {
  return publicSupabaseUrl.replace(/\/+$/, '');
}

// TODO(post-demo): rotate the service_role key and remove this literal fallback.
if (!process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NODE_ENV === 'production') {
  console.error('[SECURITY] SUPABASE_SERVICE_ROLE_KEY is not set in production; using insecure fallback key. Set SUPABASE_SERVICE_ROLE_KEY in server environment variables.');
}
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5kaGx2a3Fzd3lzZXhyZHVybHJrIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4NTM5NzY0OCwiZXhwIjoyMTAwOTczNjQ4fQ.x57j7Ev9ETNmuTxxwGTMvjZX0hF4rQbxj2dpEpu4X8I';

export const supabaseServer = createClient(supabaseUrl, supabaseServiceRoleKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
  global: {
    fetch: (url, options = {}) =>
      fetch(url, {
        ...options,
        cache: 'no-store',
      }),
  },
});
