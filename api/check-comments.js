// Polling oficial de comentarios de Instagram -> Respuesta pública + DM privado (sin Webhooks ni Porfolio).
// Pensado para ejecutarse gratis cada 1-2 minutos desde cron-job.org (o manualmente en el navegador):
//   GET https://axyra-platform.vercel.app/api/check-comments?key=TU_IG_VERIFY_TOKEN
//   Modo prueba sin responder: agrega &dry=1

const GRAPH_VERSION = "v21.0";
const DEFAULT_USERNAME = "axyra_platform";
const MAX_COMMENT_AGE_MS = 6.5 * 24 * 60 * 60 * 1000; // Ventana oficial de Private Reply: 7 días

const PUBLIC_REPLIES = [
  "¡Listo! 🙌 Te acabo de escribir por DM con toda la info.",
  "¡Enviado! 🚀 Revisa tus mensajes directos.",
  "¡Te escribí por privado! 👇 Revisa tu bandeja de mensajes.",
];

const KEYWORD_FLOWS = [
  {
    name: "axyra_bot",
    keywords: ["bot", "chatbot", "auto", "demo"],
    dmText:
      "¡Hola! 👋 Gracias por comentar.\n\n" +
      "En Axyra armamos chatbots con IA para WhatsApp, Instagram y Facebook que atienden 24/7, entienden audios y fotos, mandan tu catálogo y agendan pedidos solos.\n\n" +
      "Cuéntame: ¿de qué es tu negocio? Si prefieres, agenda tu llamada gratis de 20 min aquí 👉 https://wa.me/573187249579?text=Hola%20Axyra%2C%20vengo%20de%20Instagram%20y%20quiero%20una%20demo%20del%20chatbot%20con%20IA\n\n" +
      "🌐 https://axyra-platform.vercel.app",
  },
  {
    name: "mood_log",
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

async function graphGet(host, pathWithQuery, token) {
  const sep = pathWithQuery.includes("?") ? "&" : "?";
  const url = `https://${host}/${GRAPH_VERSION}/${pathWithQuery}${sep}access_token=${encodeURIComponent(token)}`;
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function graphPost(host, path, token, payload) {
  const url = `https://${host}/${GRAPH_VERSION}/${path}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function resolveInstagramAccount(accessToken, preferredUsername) {
  const isFacebookToken = accessToken.startsWith("EAA");
  const graphHost = isFacebookToken ? "graph.facebook.com" : "graph.instagram.com";

  // Si ya definiste IG_ACCOUNT_ID explícitamente en Vercel, úsalo directo
  if (process.env.IG_ACCOUNT_ID) {
    return {
      ok: true,
      graphHost,
      isFacebookToken,
      igAccountId: process.env.IG_ACCOUNT_ID,
      username: preferredUsername,
      effectiveToken: accessToken,
    };
  }

  if (!isFacebookToken) {
    const me = await graphGet(graphHost, "me?fields=id,username", accessToken);
    if (!me.ok || !me.data.id) {
      return { ok: false, step: "ig_me", error: me.data };
    }
    return {
      ok: true,
      graphHost,
      isFacebookToken,
      igAccountId: me.data.id,
      username: (me.data.username || preferredUsername).toLowerCase(),
      effectiveToken: accessToken,
    };
  }

  // Token tipo EAA... (Facebook Graph API): buscamos la página conectada a Instagram
  const pages = await graphGet(
    graphHost,
    "me/accounts?fields=id,name,access_token,instagram_business_account{id,username}",
    accessToken
  );

  if (!pages.ok) {
    return { ok: false, step: "fb_me_accounts", error: pages.data };
  }

  const list = Array.isArray(pages.data && pages.data.data) ? pages.data.data : [];
  const withIg = list.filter((p) => p && p.instagram_business_account && p.instagram_business_account.id);

  if (withIg.length === 0) {
    return {
      ok: false,
      step: "no_ig_business_account",
      hint:
        "No se encontró ninguna cuenta de Instagram vinculada a tus Páginas de Facebook. Vincula @axyra_platform a una Página de Facebook y asegúrate de marcar los permisos pages_show_list, pages_read_engagement, instagram_basic, instagram_manage_comments e instagram_manage_messages al generar el token.",
      pagesFound: list.map((p) => ({ id: p.id, name: p.name })),
    };
  }

  const targetPage =
    withIg.find(
      (p) => (p.instagram_business_account.username || "").toLowerCase() === preferredUsername
    ) || withIg[0];

  return {
    ok: true,
    graphHost,
    isFacebookToken,
    igAccountId: targetPage.instagram_business_account.id,
    username: (targetPage.instagram_business_account.username || preferredUsername).toLowerCase(),
    effectiveToken: targetPage.access_token || accessToken,
    pageName: targetPage.name,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const verifyToken = process.env.IG_VERIFY_TOKEN;
  const accessToken = process.env.IG_ACCESS_TOKEN;
  const ownUsername = (process.env.IG_USERNAME || DEFAULT_USERNAME).toLowerCase();

  const providedKey =
    (req.query && req.query.key) ||
    (req.headers && req.headers["x-cron-key"]) ||
    "";

  if (verifyToken && providedKey !== verifyToken) {
    return res.status(401).json({
      ok: false,
      error: "Unauthorized: pasa ?key=TU_IG_VERIFY_TOKEN en la URL",
    });
  }

  if (!accessToken) {
    return res.status(500).json({ ok: false, error: "Falta IG_ACCESS_TOKEN en Vercel" });
  }

  const dryRun = Boolean(req.query && (req.query.dry === "1" || req.query.dry === "true"));

  const account = await resolveInstagramAccount(accessToken, ownUsername);
  if (!account.ok) {
    return res.status(200).json({ ok: false, dryRun, ...account });
  }

  const mediaRes = await graphGet(
    account.graphHost,
    `${account.igAccountId}/media?fields=id,caption,media_product_type,timestamp&limit=10`,
    account.effectiveToken
  );

  if (!mediaRes.ok) {
    return res.status(200).json({
      ok: false,
      step: "fetch_media",
      account: account.username,
      error: mediaRes.data,
    });
  }

  const mediaItems = Array.isArray(mediaRes.data && mediaRes.data.data) ? mediaRes.data.data : [];
  const now = Date.now();

  let commentsScanned = 0;
  let matchedCount = 0;
  let repliedCount = 0;
  const actions = [];
  const errors = [];

  for (const media of mediaItems) {
    const commentsRes = await graphGet(
      account.graphHost,
      `${media.id}/comments?fields=id,text,username,timestamp,replies{id,username}&limit=30`,
      account.effectiveToken
    );

    if (!commentsRes.ok) {
      errors.push({ mediaId: media.id, step: "fetch_comments", error: commentsRes.data });
      continue;
    }

    const comments = Array.isArray(commentsRes.data && commentsRes.data.data)
      ? commentsRes.data.data
      : [];

    for (const comment of comments) {
      commentsScanned += 1;
      const commentId = comment && comment.id;
      const commentUser = (comment && comment.username ? comment.username : "").toLowerCase();
      const commentText = (comment && comment.text) || "";

      if (!commentId || commentUser === account.username) continue;

      // Verificar ventana de 7 días para Private Reply
      if (comment.timestamp) {
        const ageMs = now - Date.parse(comment.timestamp);
        if (!Number.isNaN(ageMs) && ageMs > MAX_COMMENT_AGE_MS) continue;
      }

      // Deduplicación sin base de datos: si ya respondimos este comentario, saltar
      const repliesList =
        comment.replies && Array.isArray(comment.replies.data) ? comment.replies.data : [];
      const alreadyReplied = repliesList.some(
        (r) => (r && r.username ? r.username.toLowerCase() : "") === account.username
      );
      if (alreadyReplied) continue;

      const flow = findMatchingFlow(commentText);
      if (!flow) continue;

      matchedCount += 1;

      if (dryRun) {
        actions.push({
          dryRun: true,
          mediaId: media.id,
          commentId,
          username: commentUser,
          text: commentText,
          flow: flow.name,
        });
        continue;
      }

      // A) Respuesta pública al comentario
      const pubRes = await graphPost(account.graphHost, `${commentId}/replies`, account.effectiveToken, {
        message: pickPublicReply(commentId),
      });

      // B) Mensaje directo privado (Private Reply oficial)
      const dmPath = account.isFacebookToken ? `${account.igAccountId}/messages` : "me/messages";
      const dmRes = await graphPost(account.graphHost, dmPath, account.effectiveToken, {
        recipient: { comment_id: commentId },
        message: { text: flow.dmText },
      });

      if (pubRes.ok || dmRes.ok) {
        repliedCount += 1;
      }
      if (!pubRes.ok) {
        errors.push({ commentId, step: "public_reply", status: pubRes.status, error: pubRes.data });
      }
      if (!dmRes.ok) {
        errors.push({ commentId, step: "private_dm", status: dmRes.status, error: dmRes.data });
      }

      actions.push({
        mediaId: media.id,
        commentId,
        username: commentUser,
        flow: flow.name,
        publicReplyOk: pubRes.ok,
        dmOk: dmRes.ok,
      });
    }
  }

  return res.status(200).json({
    ok: true,
    dryRun,
    account: account.username,
    graphHost: account.graphHost,
    mediaChecked: mediaItems.length,
    commentsScanned,
    matchedCount,
    repliedCount,
    actions,
    errors,
  });
};
