// Webhook oficial de Instagram (Comment-to-DM) para Axyra en Vercel.
// Variables de entorno requeridas en Vercel (Settings -> Environment Variables):
//   IG_VERIFY_TOKEN  -> Palabra secreta que tú elijas (ej: axyra_bot_2026)
//   IG_ACCESS_TOKEN  -> Token de acceso generado en Meta Developers (Instagram API with Instagram Login)
//   IG_USERNAME      -> Opcional, por defecto "axyra_platform"

const GRAPH_VERSION = "v21.0";
const DEFAULT_USERNAME = "axyra_platform";

const PUBLIC_REPLIES = [
  "¡Listo! 🙌 Te acabo de escribir por DM con toda la info.",
  "¡Enviado! 🚀 Revisa tus mensajes directos.",
  "¡Te escribí por privado! 👇 Revisa tu bandeja de mensajes.",
];

const KEYWORD_FLOWS = [
  {
    keywords: ["bot", "chatbot", "auto", "demo"],
    dmText:
      "¡Hola! 👋 Gracias por comentar.\n\n" +
      "En Axyra armamos chatbots con IA para WhatsApp, Instagram y Facebook que atienden 24/7, entienden audios y fotos, mandan tu catálogo y agendan pedidos solos.\n\n" +
      "Cuéntame: ¿de qué es tu negocio? Si prefieres, agenda tu llamada gratis de 20 min aquí 👉 https://wa.me/573187249579?text=Hola%20Axyra%2C%20vengo%20de%20Instagram%20y%20quiero%20una%20demo%20del%20chatbot%20con%20IA\n\n" +
      "🌐 https://axyra-platform.vercel.app",
  },
  {
    keywords: ["mood", "diario", "app"],
    dmText:
      "¡Hola! ✨ Aquí tienes el acceso gratis a Mood Log (nuestro diario personal de ánimo):\n\n" +
      "👉 https://mood-log-app-main.vercel.app\n\n" +
      "Puedes instalarla directo en tu celular sin tiendas de apps. ¡Cuéntanos qué te parece!",
  },
];

function findMatchingFlow(commentText) {
  const normalized = (commentText || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return KEYWORD_FLOWS.find((flow) =>
    flow.keywords.some((kw) => new RegExp(`\\b${kw}\\b`, "i").test(normalized))
  );
}

function pickPublicReply(commentId) {
  let hash = 0;
  for (let i = 0; i < commentId.length; i += 1) {
    hash = (hash * 31 + commentId.charCodeAt(i)) >>> 0;
  }
  return PUBLIC_REPLIES[hash % PUBLIC_REPLIES.length];
}

async function callMetaGraph(host, path, token, payload) {
  const url = `https://${host}/${GRAPH_VERSION}/${path}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error(`[IG Webhook] Error en ${host}/${path}:`, response.status, data);
  }
  return { ok: response.ok, status: response.status, data };
}

module.exports = async function handler(req, res) {
  const verifyToken = process.env.IG_VERIFY_TOKEN;
  const accessToken = process.env.IG_ACCESS_TOKEN;
  const ownUsername = (process.env.IG_USERNAME || DEFAULT_USERNAME).toLowerCase();

  // 1. Verificación del webhook por parte de Meta Developers
  if (req.method === "GET") {
    const mode = req.query && req.query["hub.mode"];
    const token = req.query && req.query["hub.verify_token"];
    const challenge = req.query && req.query["hub.challenge"];

    if (mode === "subscribe") {
      if (verifyToken && token === verifyToken) {
        return res.status(200).send(challenge);
      }
      return res.status(403).send("Verify token mismatch");
    }

    return res.status(200).json({
      ok: true,
      service: "Axyra Instagram Comment-to-DM Webhook",
      configured: Boolean(verifyToken && accessToken),
    });
  }

  // 2. Recepción de eventos de comentarios desde Meta
  if (req.method === "POST") {
    if (!accessToken) {
      console.error("[IG Webhook] Falta la variable de entorno IG_ACCESS_TOKEN");
      return res.status(200).json({ ok: false, error: "missing_access_token" });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (err) {
        console.error("[IG Webhook] JSON inválido:", err.message);
        return res.status(200).json({ ok: false });
      }
    }

    const isFacebookToken = accessToken.startsWith("EAA");
    const graphHost = isFacebookToken ? "graph.facebook.com" : "graph.instagram.com";
    const entries = Array.isArray(body && body.entry) ? body.entry : [];

    for (const entry of entries) {
      const entryId = entry && entry.id ? String(entry.id) : "me";
      const dmTarget = isFacebookToken ? `${entryId}/messages` : "me/messages";
      const changes = Array.isArray(entry && entry.changes) ? entry.changes : [];

      for (const change of changes) {
        if (!change || change.field !== "comments") continue;

        const value = change.value || {};
        const commentId = value.id;
        const text = value.text || "";
        const username = (value.from && value.from.username ? value.from.username : "").toLowerCase();

        // Ignorar comentarios propios o sin ID
        if (!commentId || username === ownUsername) continue;

        const flow = findMatchingFlow(text);
        if (!flow) continue;

        console.log(`[IG Webhook] Match de @${username} en comentario ${commentId} (${graphHost})`);

        // A) Respuesta pública al comentario
        await callMetaGraph(graphHost, `${commentId}/replies`, accessToken, {
          message: pickPublicReply(commentId),
        });

        // B) Mensaje directo privado (Private Reply oficial de Instagram)
        await callMetaGraph(graphHost, dmTarget, accessToken, {
          recipient: { comment_id: commentId },
          message: { text: flow.dmText },
        });
      }
    }

    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: "Method not allowed" });
};
