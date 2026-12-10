import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.6";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !serviceRoleKey) {
      return new Response(
        JSON.stringify({ error: "Configuração do servidor ausente." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 500 }
      );
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

    if (!jwt) {
      return new Response(
        JSON.stringify({ error: "Autenticação obrigatória para gerar link administrativo." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 401 }
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerData, error: callerErr } = await supabaseAdmin.auth.getUser(jwt);
    if (callerErr || !callerData?.user) {
      return new Response(
        JSON.stringify({ error: "Sessão inválida ou expirada." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 401 }
      );
    }

    const caller = callerData.user;
    let callerPerfil: { role?: string | null; status?: string | null } | null = null;

    const { data: perfilById } = await supabaseAdmin
      .from("perfis")
      .select("role, status")
      .eq("id", caller.id)
      .maybeSingle();

    if (perfilById) {
      callerPerfil = perfilById;
    } else if (caller.email) {
      const { data: perfilByEmail } = await supabaseAdmin
        .from("perfis")
        .select("role, status")
        .ilike("email", caller.email.trim().toLowerCase())
        .maybeSingle();
      if (perfilByEmail) callerPerfil = perfilByEmail;
    }

    if (!callerPerfil || callerPerfil.role !== "gestor" || callerPerfil.status === "Inativo") {
      return new Response(
        JSON.stringify({ error: "Apenas gestores ativos podem gerar links administrativos de recuperação." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 }
      );
    }

    const body = await req.json();
    const cleanEmail = String(body?.email ?? "").trim().toLowerCase();
    const originHeader = req.headers.get("origin");
    const fallbackRedirect = originHeader
      ? `${originHeader.replace(/\/$/, "")}/redefinir-senha`
      : "https://ms-sus-aprosoja.vercel.app/redefinir-senha";
    const redirectTo =
      typeof body?.redirectTo === "string" && body.redirectTo.trim().startsWith("http")
        ? body.redirectTo.trim()
        : fallbackRedirect;

    if (!cleanEmail) {
      return new Response(
        JSON.stringify({ error: "E-mail do usuário é obrigatório." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      );
    }

    const { data: targetPerfil } = await supabaseAdmin
      .from("perfis")
      .select("status")
      .ilike("email", cleanEmail)
      .maybeSingle();

    if (targetPerfil?.status === "Inativo") {
      return new Response(
        JSON.stringify({ error: "Este usuário está Inativo. Ative o acesso antes de gerar o link de redefinição." }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      );
    }

    const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: "recovery",
      email: cleanEmail,
      options: { redirectTo },
    });

    if (linkError || !linkData?.properties?.action_link) {
      return new Response(
        JSON.stringify({
          error: linkError?.message || "Não foi possível gerar o link de recuperação para este e-mail.",
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      );
    }

    return new Response(
      JSON.stringify({
        success: true,
        message: "Link de recuperação gerado com sucesso.",
        action_link: linkData.properties.action_link,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Erro ao processar recuperação de senha.";
    return new Response(
      JSON.stringify({ error: message }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
    );
  }
});
