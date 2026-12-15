// Tira do corpo do webhook da Meta só o que interessa, num formato estável.
// Formatos aceitos (docs-meta-instagram, páginas webhooks/examples e business-messaging/instagram-messaging/webhooks):
// - `entry[].messaging[]`: o formato real dos eventos de mensagem do Instagram;
// - `entry[].changes[]` com `field` = messages, messaging_postbacks ou messaging_referral: o formato que o painel usa no
//   botão "Testar"; o `value` tem a mesma forma de um item de `messaging`.
// - `entry[].changes[]` com `field` = comments: o comentário num post ou reel (evento `comentario`). Comentário da própria conta
//   (as respostas públicas que ela mesma dá) não vira evento.
// - mensagem sem `mid` e sem texto, só com `message.admin_text` e/ou `message.handoff_reason`: o aviso de que o assistente de IA da
//   Meta (Meta Business Agent) passou a conversa (evento `aviso_do_assistente`). Receber o aviso não transfere o controle da conversa.
// Ignora: eco (is_echo), mensagem apagada, read/seen, delivery e reação. O que não é nada disso e tem outro campo vira `outro`.

import type { NovoEvento, Referral } from "./tipos.ts";

const MAXIMO_DE_TEXTO = 2000;
const CAMPOS_DE_MENSAGEM = new Set(["messages", "messaging_postbacks", "messaging_referral"]);
// Campos de um item de `messaging` que não geram evento nenhum.
const CAMPOS_QUE_NAO_CONTAM = new Set(["sender", "recipient", "timestamp", "read", "seen", "delivery", "reaction", "message_reactions"]);

type Solto = Record<string, unknown>;

const ehObjeto = (v: unknown): v is Solto => typeof v === "object" && v !== null && !Array.isArray(v);

/** Texto não vazio, cortado; senão null. */
function texto(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  return [...v].slice(0, MAXIMO_DE_TEXTO).join("");
}

/** Id da Meta: texto ou número, como texto. */
function ident(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
}

function numero(v: unknown): number | null {
  const n = typeof v === "string" && v !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function lerReferral(v: unknown): Referral | null {
  if (!ehObjeto(v)) return null;
  const r: Referral = { ref: texto(v.ref), source: texto(v.source), type: texto(v.type), ad_id: texto(ident(v.ad_id)) };
  return r.ref || r.source || r.type || r.ad_id ? r : null;
}

function deUmItem(ev: unknown, entry: Solto): NovoEvento | null {
  if (!ehObjeto(ev)) return null;
  const sender = ident(ehObjeto(ev.sender) ? ev.sender.id : undefined);
  const recipient = ident(ehObjeto(ev.recipient) ? ev.recipient.id : undefined) || ident(entry.id);
  const timestamp = numero(ev.timestamp) ?? numero(entry.time) ?? Date.now();
  const base = { sender_id: sender, recipient_id: recipient, timestamp, titulo: null, payload: null, texto: null, referral: null };

  if (ehObjeto(ev.message)) {
    const m = ev.message;
    if (m.is_echo === true || m.is_deleted === true) return null;
    const mid = texto(m.mid);
    const quick = ehObjeto(m.quick_reply) ? texto(m.quick_reply.payload) : null;
    const corpo = texto(m.text);
    // Aviso de passagem de conversa do assistente da Meta: não tem `mid` nem texto (a doc diz que não há mensagem por trás).
    if (mid === null && corpo === null && (m.admin_text !== undefined || m.handoff_reason !== undefined)) {
      const razao = texto(m.handoff_reason);
      return { ...base, tipo: "aviso_do_assistente", chave: `a:${sender}:${timestamp}:${razao ?? ""}`, titulo: razao, texto: texto(m.admin_text) };
    }
    return {
      ...base,
      tipo: quick !== null ? "quick_reply" : "mensagem",
      chave: mid ?? `m:${sender}:${timestamp}:${corpo ?? ""}`,
      payload: quick,
      texto: corpo,
      referral: lerReferral(m.referral),
    };
  }

  if (ehObjeto(ev.postback)) {
    const p = ev.postback;
    const mid = texto(p.mid);
    const payload = texto(p.payload);
    return {
      ...base,
      tipo: "postback",
      chave: mid ?? `p:${sender}:${timestamp}:${payload ?? ""}`,
      titulo: texto(p.title),
      payload,
    };
  }

  if (ehObjeto(ev.referral)) {
    const r = lerReferral(ev.referral);
    return { ...base, tipo: "referral", chave: `r:${sender}:${timestamp}:${r?.ref ?? ""}`, referral: r };
  }

  const outro = Object.keys(ev).find((k) => !CAMPOS_QUE_NAO_CONTAM.has(k));
  if (outro === undefined) return null;
  return { ...base, tipo: "outro", chave: `o:${outro}:${sender}:${timestamp}`, titulo: outro };
}

/** Um comentário (`changes[].value` do campo `comments`). Comentário da própria conta, ou sem id, não vira evento. */
function deUmComentario(v: unknown, entry: Solto): NovoEvento | null {
  if (!ehObjeto(v)) return null;
  const id = ident(v.id) || ident(v.comment_id);
  if (id === "") return null;
  const conta = ident(entry.id);
  const de = ehObjeto(v.from) ? v.from : {};
  const quem = ident(de.id);
  if (quem !== "" && quem === conta) return null;
  const media = ehObjeto(v.media) ? v.media : {};
  return {
    tipo: "comentario",
    chave: `c:${id}`,
    sender_id: quem,
    recipient_id: conta,
    timestamp: numero(entry.time) ?? Date.now(),
    titulo: null,
    payload: null,
    texto: texto(v.text),
    referral: null,
    comentario: {
      id,
      midia_id: texto(ident(media.id)),
      midia_tipo: texto(media.media_product_type),
      parent_id: texto(ident(v.parent_id)),
      usuario: texto(de.username),
    },
  };
}

/** Todos os eventos úteis de um corpo do webhook, na ordem em que vieram. Nunca lança. */
export function extrairEventos(corpo: unknown): NovoEvento[] {
  const saida: NovoEvento[] = [];
  const entradas = ehObjeto(corpo) && Array.isArray(corpo.entry) ? corpo.entry : [];
  for (const entry of entradas) {
    if (!ehObjeto(entry)) continue;
    if (Array.isArray(entry.messaging)) {
      for (const item of entry.messaging) {
        const e = deUmItem(item, entry);
        if (e) saida.push(e);
      }
    }
    if (Array.isArray(entry.changes)) {
      for (const mudanca of entry.changes) {
        if (!ehObjeto(mudanca) || typeof mudanca.field !== "string") continue;
        if (mudanca.field === "comments") {
          const c = deUmComentario(mudanca.value, entry);
          if (c) saida.push(c);
          continue;
        }
        if (!CAMPOS_DE_MENSAGEM.has(mudanca.field)) continue;
        const e = deUmItem(mudanca.value, entry);
        if (e) saida.push(e);
      }
    }
  }
  return saida;
}
