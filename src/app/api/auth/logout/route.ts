import { NextResponse } from "next/server";
import { DEV_SESSION_COOKIE } from "@/lib/dev-session";
import { createClient as createServerSupabaseClient } from "@/lib/supabase/server";

export async function POST() {
  if (
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    try {
      const supabase = await createServerSupabaseClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore Supabase signOut errors when no active cookie session exists
    }
  }

  const response = NextResponse.json({ ok: true }, { status: 200 });
  response.cookies.set(DEV_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });

  return response;
}
