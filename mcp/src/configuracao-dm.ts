// 0.10.0: a configuração da conversa pela Messaging API do login do Instagram: ice breakers, menu fixo (persistent menu) e mensagens
// de boas-vindas (welcome message flows). Aqui só há regras de campo, montagem do corpo e leitura da resposta da Meta (sem rede).
//
// Fonte: docs "Ice breakers", "The persistent menu" e "Welcome message flows" (Instagram API with Instagram Login).
// - Ice breakers: `POST /<ID da conta>/messenger_profile` com `platform: "instagram"` e `ice_breakers: [{ call_to_actions: [{question, payload}], locale? }]`.
//   Até 4 perguntas por conjunto (a doc). O limite de 80 caracteres da pergunta é o da Messaging API da Meta (a página do Instagram não o diz).
// - Menu fixo: `persistent_menu: [{ locale, call_to_actions: [{type: "postback", title, payload} | {type: "web_url", title, url}] }]`. A página
//   manda pôr `composer_input_disabled` e `webview_height_ratio`, mas a própria seção "Limitations" diz que os dois NÃO estão disponíveis no
//   Instagram, e o exemplo de pedido não os leva: seguimos o exemplo. A doc só recomenda até 5 itens; o teto duro (20) é o da Messaging API.
// - Boas-vindas: `POST /<ID da conta>/welcome_message_flows` com `eligible_platforms: ["instagram"]`, `name` e `welcome_message_flow: [{ message: { text, quick_replies } }]`.
//   `quick_replies` é obrigatório (a doc); só disparam para quem chega por anúncio de clique para o Direct.
// Payload: a doc deixa o `payload` do toque como "o conteúdo que você quer receber"; o toque se lê com ig_eventos_recebidos (0.11.0, webhook com fila); sem `payload` vale o título.

import { conferirUrlHttps, MAXIMO_DO_PAYLOAD, normalizarRespostasRapidas, type RespostaRapida } from "./botoes-e-cartao.ts";

export const MAXIMO_DE_ICE_BREAKERS = 4;
/** O limite da pergunta é o da Messaging API da Meta (80 caracteres); a página do Instagram não o publica. */
export const MAXIMO_DA_PERGUNTA = 80;
/** A doc recomenda até 5 itens no menu; o teto duro é o da Messaging API (20). */
export const MAXIMO_DE_ITENS_DO_MENU = 20;
export const ITENS_RECOMENDADOS_NO_MENU = 5;
export const MAXIMO_DO_TITULO_DO_MENU = 30;
export const MAXIMO_DE_IDIOMAS = 20;
export const MAXIMO_DO_NOME_DA_BOAS_VINDAS = 100;
/** O texto da boas-vindas segue o limite de uma DM (1.000 bytes em UTF-8). */
export const MAXIMO_DO_TEXTO_DA_BOAS_VINDAS_BYTES = 1000;

/** Código de idioma da doc: idioma ISO 639-1 e país ISO 3166-1, `pt_BR`. */
const LOCALE = /^[a-z]{2}_[A-Z]{2}$/;

const letras = (t: string): number => [...t].length;
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Pergunta {
  pergunta: string;
  payload: string;
}
export interface ConjuntoDePerguntas {
  /** Sem `locale` é o conjunto padrão. */
  locale?: string;
  perguntas: Pergunta[];
}

export type ItemDoMenu = { tipo: "web_url"; titulo: string; url: string } | { tipo: "postback"; titulo: string; payload: string };
export interface ConjuntoDoMenu {
  /** `default` é o menu padrão. */
  locale: string;
  itens: ItemDoMenu[];
}

export interface BoasVindas {
  nome: string;
  texto: string;
  respostas_rapidas: RespostaRapida[];
}

function conferirLocale(bruto: unknown, onde: string): string {
  if (typeof bruto !== "string" || !LOCALE.test(bruto.trim())) throw new Error(`${onde}: o idioma precisa ser o código do idioma e do país, como pt_BR ou en_US.`);
  return bruto.trim();
}

function normalizarPayload(r: Record<string, unknown>, padrao: string, onde: string): string {
  if (r.payload === undefined || r.payload === null) return padrao;
  if (typeof r.payload !== "string" || r.payload.trim() === "") throw new Error(`${onde}: o \`payload\` precisa ser um texto (ou tire o campo: então vale o título).`);
  if (letras(r.payload) > MAXIMO_DO_PAYLOAD) throw new Error(`${onde}: o \`payload\` tem ${letras(r.payload)} caracteres; o máximo é ${MAXIMO_DO_PAYLOAD.toLocaleString("pt-BR")}.`);
  return r.payload;
}

// ---- ice breakers ----

/** Confere uma lista de 1 a 4 perguntas `{pergunta, payload?}`. Lança a frase em português. */
export function normalizarPerguntas(brutas: unknown, onde = "Perguntas"): Pergunta[] {
  if (!Array.isArray(brutas) || brutas.length === 0) throw new Error(`${onde}: mande de 1 a ${MAXIMO_DE_ICE_BREAKERS} perguntas, cada uma com \`pergunta\` e, se quiser, \`payload\`.`);
  if (brutas.length > MAXIMO_DE_ICE_BREAKERS) throw new Error(`${onde}: ${brutas.length} perguntas; o Instagram aceita no máximo ${MAXIMO_DE_ICE_BREAKERS}.`);
  const vistas = new Set<string>();
  return brutas.map((bruta, i) => {
    const aqui = `${onde}, pergunta ${i + 1}`;
    if (!ehObjeto(bruta)) throw new Error(`${aqui}: cada pergunta é um objeto com \`pergunta\` e, se quiser, \`payload\`.`);
    const extra = Object.keys(bruta).filter((k) => k !== "pergunta" && k !== "payload");
    if (extra.length > 0) throw new Error(`${aqui}: a pergunta só tem \`pergunta\` e \`payload\` (veio ${extra.map((k) => `\`${k}\``).join(", ")}).`);
    if (typeof bruta.pergunta !== "string" || bruta.pergunta.trim() === "") throw new Error(`${aqui}: falta o texto da pergunta.`);
    const pergunta = bruta.pergunta.trim();
    if (letras(pergunta) > MAXIMO_DA_PERGUNTA) throw new Error(`${aqui}: a pergunta tem ${letras(pergunta)} caracteres; o máximo é ${MAXIMO_DA_PERGUNTA}.`);
    if (vistas.has(pergunta.toLowerCase())) throw new Error(`${aqui}: a pergunta "${pergunta}" aparece duas vezes.`);
    vistas.add(pergunta.toLowerCase());
    return { pergunta, payload: normalizarPayload(bruta, pergunta, aqui) };
  });
}

/** Junta o conjunto padrão e os por idioma (sem repetir idioma). Lança a frase em português. */
export function conferirIceBreakers(padrao: unknown, porIdioma: unknown): ConjuntoDePerguntas[] {
  const conjuntos: ConjuntoDePerguntas[] = [{ perguntas: normalizarPerguntas(padrao) }];
  if (porIdioma === undefined || porIdioma === null) return conjuntos;
  if (!Array.isArray(porIdioma)) throw new Error("`por_idioma` é uma lista de {locale, perguntas}.");
  if (porIdioma.length > MAXIMO_DE_IDIOMAS) throw new Error(`Idiomas demais: ${porIdioma.length}; o máximo é ${MAXIMO_DE_IDIOMAS}.`);
  const vistos = new Set<string>();
  for (const [i, c] of porIdioma.entries()) {
    const onde = `Idioma ${i + 1}`;
    if (!ehObjeto(c)) throw new Error(`${onde}: é um objeto com \`locale\` e \`perguntas\`.`);
    const extra = Object.keys(c).filter((k) => k !== "locale" && k !== "perguntas");
    if (extra.length > 0) throw new Error(`${onde}: só tem \`locale\` e \`perguntas\` (veio ${extra.map((k) => `\`${k}\``).join(", ")}).`);
    const locale = conferirLocale(c.locale, onde);
    if (vistos.has(locale)) throw new Error(`${onde}: o idioma ${locale} aparece duas vezes.`);
    vistos.add(locale);
    conjuntos.push({ locale, perguntas: normalizarPerguntas(c.perguntas, `${onde} (${locale}), perguntas`) });
  }
  return conjuntos;
}

/** O corpo de `POST /<ID da conta>/messenger_profile` dos ice breakers. */
export function corpoDeIceBreakers(conjuntos: readonly ConjuntoDePerguntas[]): Record<string, unknown> {
  return {
    platform: "instagram",
    ice_breakers: conjuntos.map((c) => ({
      call_to_actions: c.perguntas.map((p) => ({ question: p.pergunta, payload: p.payload })),
      ...(c.locale !== undefined ? { locale: c.locale } : {}),
    })),
  };
}

/** O corpo de `DELETE /<ID da conta>/messenger_profile` (a doc apaga com `fields` no corpo). */
export const corpoDeApagar = (campo: "ice_breakers" | "persistent_menu"): Record<string, unknown> => ({ fields: [campo] });

// ---- menu fixo ----

function normalizarItemDoMenu(bruto: unknown, onde: string): ItemDoMenu {
  if (!ehObjeto(bruto)) throw new Error(`${onde}: cada item é um objeto com \`tipo\`, \`titulo\` e \`url\` (web_url) ou \`payload\` (postback).`);
  const extra = Object.keys(bruto).filter((k) => !["tipo", "titulo", "url", "payload"].includes(k));
  if (extra.length > 0) throw new Error(`${onde}: campo desconhecido (${extra.map((k) => `\`${k}\``).join(", ")}). O item tem \`tipo\`, \`titulo\`, \`url\` e \`payload\`.`);
  const tipo = typeof bruto.tipo === "string" ? bruto.tipo.trim().toLowerCase() : "";
  if (tipo !== "web_url" && tipo !== "postback") throw new Error(`${onde}: o \`tipo\` é \`web_url\` (abre um link) ou \`postback\` (manda o payload ao webhook).`);
  if (typeof bruto.titulo !== "string" || bruto.titulo.trim() === "") throw new Error(`${onde}: o item precisa de um título.`);
  const titulo = bruto.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DO_MENU) throw new Error(`${onde}: o título "${titulo}" tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_MENU}.`);
  if (tipo === "web_url") {
    if (bruto.payload !== undefined && bruto.payload !== null) throw new Error(`${onde}: um item \`web_url\` não leva \`payload\`, só \`url\`.`);
    return { tipo, titulo, url: conferirUrlHttps(bruto.url, `${onde}, URL`) };
  }
  if (bruto.url !== undefined && bruto.url !== null) throw new Error(`${onde}: um item \`postback\` não leva \`url\`, só \`payload\`.`);
  return { tipo, titulo, payload: normalizarPayload(bruto, titulo, onde) };
}

/** Confere os itens de um menu (de 1 a 20). Lança a frase em português. */
export function normalizarItensDoMenu(brutos: unknown, onde = "Itens"): ItemDoMenu[] {
  if (!Array.isArray(brutos) || brutos.length === 0) throw new Error(`${onde}: mande de 1 a ${MAXIMO_DE_ITENS_DO_MENU} itens, cada um com \`tipo\` e \`titulo\`.`);
  if (brutos.length > MAXIMO_DE_ITENS_DO_MENU) throw new Error(`${onde}: ${brutos.length} itens; o máximo é ${MAXIMO_DE_ITENS_DO_MENU} (e a Meta recomenda até ${ITENS_RECOMENDADOS_NO_MENU}).`);
  return brutos.map((b, i) => normalizarItemDoMenu(b, `${onde}, item ${i + 1}`));
}

/** Junta o menu padrão e os por idioma (sem repetir idioma). Lança a frase em português. */
export function conferirMenu(padrao: unknown, porIdioma: unknown): ConjuntoDoMenu[] {
  const conjuntos: ConjuntoDoMenu[] = [{ locale: "default", itens: normalizarItensDoMenu(padrao) }];
  if (porIdioma === undefined || porIdioma === null) return conjuntos;
  if (!Array.isArray(porIdioma)) throw new Error("`por_idioma` é uma lista de {locale, itens}.");
  if (porIdioma.length > MAXIMO_DE_IDIOMAS) throw new Error(`Idiomas demais: ${porIdioma.length}; o máximo é ${MAXIMO_DE_IDIOMAS}.`);
  const vistos = new Set<string>();
  for (const [i, c] of porIdioma.entries()) {
    const onde = `Idioma ${i + 1}`;
    if (!ehObjeto(c)) throw new Error(`${onde}: é um objeto com \`locale\` e \`itens\`.`);
    const extra = Object.keys(c).filter((k) => k !== "locale" && k !== "itens");
    if (extra.length > 0) throw new Error(`${onde}: só tem \`locale\` e \`itens\` (veio ${extra.map((k) => `\`${k}\``).join(", ")}).`);
    const locale = conferirLocale(c.locale, onde);
    if (vistos.has(locale)) throw new Error(`${onde}: o idioma ${locale} aparece duas vezes.`);
    vistos.add(locale);
    conjuntos.push({ locale, itens: normalizarItensDoMenu(c.itens, `${onde} (${locale}), itens`) });
  }
  return conjuntos;
}

/** O corpo de `POST /<ID da conta>/messenger_profile` do menu fixo. */
export function corpoDoMenu(conjuntos: readonly ConjuntoDoMenu[]): Record<string, unknown> {
  return {
    platform: "instagram",
    persistent_menu: conjuntos.map((c) => ({
      locale: c.locale,
      call_to_actions: c.itens.map((i) => (i.tipo === "web_url" ? { type: "web_url", title: i.titulo, url: i.url } : { type: "postback", title: i.titulo, payload: i.payload })),
    })),
  };
}

// ---- boas-vindas ----

function conferirNomeDaBoasVindas(bruto: unknown): string {
  if (typeof bruto !== "string" || bruto.trim() === "") throw new Error("Falta o nome da mensagem de boas-vindas.");
  const nome = bruto.trim();
  if (letras(nome) > MAXIMO_DO_NOME_DA_BOAS_VINDAS) throw new Error(`O nome tem ${letras(nome)} caracteres; o máximo é ${MAXIMO_DO_NOME_DA_BOAS_VINDAS}.`);
  return nome;
}

function conferirTextoDaBoasVindas(bruto: unknown): string {
  if (typeof bruto !== "string" || bruto.trim() === "") throw new Error("Falta o texto da mensagem de boas-vindas.");
  const bytes = Buffer.byteLength(bruto, "utf8");
  if (bytes > MAXIMO_DO_TEXTO_DA_BOAS_VINDAS_BYTES) throw new Error(`Texto grande demais: ${bytes} bytes (o limite é ${MAXIMO_DO_TEXTO_DA_BOAS_VINDAS_BYTES}).`);
  return bruto;
}

/** A mensagem (texto e respostas rápidas) de uma boas-vindas: as respostas são obrigatórias (a doc). Lança a frase em português. */
export function conferirMensagemDeBoasVindas(texto: unknown, respostas: unknown): { texto: string; respostas_rapidas: RespostaRapida[] } {
  const t = conferirTextoDaBoasVindas(texto);
  const r = normalizarRespostasRapidas(respostas);
  if (r === undefined) throw new Error("A mensagem de boas-vindas precisa de `respostas_rapidas` (de 1 a 13): a doc da Meta pede o texto e as respostas rápidas juntos.");
  return { texto: t, respostas_rapidas: r };
}

export function conferirBoasVindas(args: { nome?: unknown; texto?: unknown; respostas_rapidas?: unknown }): BoasVindas {
  return { nome: conferirNomeDaBoasVindas(args.nome), ...conferirMensagemDeBoasVindas(args.texto, args.respostas_rapidas) };
}

const mensagemDaMeta = (texto: string, respostas: readonly RespostaRapida[]) => ({
  text: texto,
  quick_replies: respostas.map((r) => ({ content_type: "text" as const, title: r.titulo, payload: r.payload })),
});

/** O corpo de `POST /<ID da conta>/welcome_message_flows` (criar). */
export function corpoDeCriarBoasVindas(b: BoasVindas): Record<string, unknown> {
  return { eligible_platforms: ["instagram"], name: b.nome, welcome_message_flow: [{ message: mensagemDaMeta(b.texto, b.respostas_rapidas) }] };
}

/** Confere o que muda numa edição: o nome, a mensagem (texto e respostas juntos), ou os dois. Lança a frase em português. */
export function conferirEdicaoDeBoasVindas(args: { nome?: unknown; texto?: unknown; respostas_rapidas?: unknown }): { nome?: string; texto?: string; respostas_rapidas?: RespostaRapida[] } {
  const temNome = args.nome !== undefined;
  const temTexto = args.texto !== undefined;
  const temRespostas = args.respostas_rapidas !== undefined;
  if (!temNome && !temTexto && !temRespostas) throw new Error("Diga o que mudar: o `nome` ou a mensagem (`texto` e `respostas_rapidas`).");
  if (temTexto !== temRespostas) throw new Error("Para mudar a mensagem, mande `texto` e `respostas_rapidas` juntos: a Meta pede os dois.");
  return {
    ...(temNome ? { nome: conferirNomeDaBoasVindas(args.nome) } : {}),
    ...(temTexto ? (({ texto, respostas_rapidas }) => ({ texto, respostas_rapidas }))(conferirMensagemDeBoasVindas(args.texto, args.respostas_rapidas)) : {}),
  };
}

/** O corpo de `POST /<ID da conta>/welcome_message_flows?flow_id=…` (editar): só o que muda. O `flow_id` vai na query, como na doc. */
export function corpoDeEditarBoasVindas(e: { nome?: string; texto?: string; respostas_rapidas?: RespostaRapida[] }): Record<string, unknown> {
  return {
    ...(e.nome !== undefined ? { name: e.nome } : {}),
    ...(e.texto !== undefined && e.respostas_rapidas !== undefined ? { welcome_message: { message: mensagemDaMeta(e.texto, e.respostas_rapidas) } } : {}),
  };
}

// ---- ler o que a Meta devolve ----

const texto = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** `{ data: [{ call_to_actions: [{question, payload}], locale? }] }` → conjuntos. */
export function lerIceBreakers(bruto: unknown): ConjuntoDePerguntas[] {
  const data = ehObjeto(bruto) && Array.isArray(bruto.data) ? bruto.data : [];
  const conjuntos: ConjuntoDePerguntas[] = [];
  for (const entrada of data) {
    if (!ehObjeto(entrada)) continue;
    // A Meta devolve `{data: [{ice_breakers: [...]}]}` em algumas bordas e `{data: [{call_to_actions, locale}]}` na outra.
    const grupos = Array.isArray(entrada.ice_breakers) ? entrada.ice_breakers : [entrada];
    for (const g of grupos) {
      if (!ehObjeto(g) || !Array.isArray(g.call_to_actions)) continue;
      const perguntas = g.call_to_actions.filter(ehObjeto).map((c) => ({ pergunta: texto(c.question) ?? "", payload: texto(c.payload) ?? "" }));
      const locale = texto(g.locale);
      conjuntos.push({ ...(locale !== null ? { locale } : {}), perguntas });
    }
  }
  return conjuntos;
}

/** `{ data: [{ persistent_menu: [{ locale, call_to_actions }] }] }` → conjuntos. */
export function lerMenu(bruto: unknown): ConjuntoDoMenu[] {
  const data = ehObjeto(bruto) && Array.isArray(bruto.data) ? bruto.data : [];
  const conjuntos: ConjuntoDoMenu[] = [];
  for (const entrada of data) {
    if (!ehObjeto(entrada)) continue;
    const grupos = Array.isArray(entrada.persistent_menu) ? entrada.persistent_menu : [entrada];
    for (const g of grupos) {
      if (!ehObjeto(g) || !Array.isArray(g.call_to_actions)) continue;
      const itens = g.call_to_actions.filter(ehObjeto).map((c): ItemDoMenu => (c.type === "web_url" ? { tipo: "web_url", titulo: texto(c.title) ?? "", url: texto(c.url) ?? "" } : { tipo: "postback", titulo: texto(c.title) ?? "", payload: texto(c.payload) ?? "" }));
      conjuntos.push({ locale: texto(g.locale) ?? "default", itens });
    }
  }
  return conjuntos;
}

export interface FluxoDeBoasVindas {
  id: string;
  nome: string | null;
  mensagem: unknown;
  plataformas: string[];
  atualizado_em: string | null;
  usado_em_anuncio: boolean | null;
}

/** A lista de fluxos: a doc mostra um array solto; a Graph costuma devolver `{ data: [...] }`; um fluxo só vem como objeto. */
export function lerFluxos(bruto: unknown): FluxoDeBoasVindas[] {
  const lista = Array.isArray(bruto) ? bruto : ehObjeto(bruto) && Array.isArray(bruto.data) ? bruto.data : ehObjeto(bruto) && typeof bruto.id === "string" ? [bruto] : [];
  return lista.filter(ehObjeto).flatMap((f) =>
    typeof f.id === "string"
      ? [{
          id: f.id,
          nome: texto(f.name),
          mensagem: f.welcome_message ?? f.welcome_message_flow ?? null,
          plataformas: Array.isArray(f.eligible_platforms) ? f.eligible_platforms.filter((p): p is string => typeof p === "string") : [],
          atualizado_em: texto(f.last_update_time),
          usado_em_anuncio: typeof f.is_used_in_ad === "boolean" ? f.is_used_in_ad : null,
        }]
      : [],
  );
}

// ---- o que o dono lê no formulário ----

export const linhasDasPerguntas = (perguntas: readonly Pergunta[]): string[] => perguntas.map((p, i) => `${i + 1}. ${p.pergunta}${p.payload !== p.pergunta ? ` (payload: ${p.payload})` : ""}`);

export function linhasDoMenu(itens: readonly ItemDoMenu[]): string[] {
  return itens.map((i, n) => `${n + 1}. ${i.titulo} → ${i.tipo === "web_url" ? i.url : `resposta ao webhook${i.payload !== i.titulo ? ` (payload: ${i.payload})` : ""}`}`);
}

export const rotuloDoIdioma = (locale: string | undefined): string => (locale === undefined || locale === "default" ? "Padrão" : locale);
