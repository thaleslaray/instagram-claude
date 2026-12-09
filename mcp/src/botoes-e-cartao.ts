// 0.9.0: botão com link e cartão numa DM (e na resposta no privado), pela Messaging API do Instagram (POST /{ig}/messages).
//
// - `botoes`: modelo "button" da Meta. O texto da mensagem vai como `text` do modelo (até 640 caracteres) e leva de 1 a 3 botões
//   `web_url` (título até 20 caracteres, URL https). Nunca há uma mensagem de texto separada.
// - `cartao`: modelo "generic" da Meta. De 1 a 10 elementos (carrossel); cada um tem título (até 80), subtítulo (até 80), imagem
//   (https), link ao tocar (https) e até 3 botões `web_url`. O cartão não tem texto de mensagem.
// - Um modelo por mensagem: `botoes` e `cartao` não vão juntos (a mensagem tem um anexo só).
// - Só `web_url`: o botão `postback` exige um webhook que este servidor não tem.
// - Resposta pública a comentário NÃO aceita botão nem cartão (o Instagram só desenha isso em DM).
// - 0.10.0: `respostas_rapidas`: quick replies (`message.quick_replies`, só `content_type: "text"`, até 13). Vão junto do TEXTO simples
//   (`text` + `quick_replies`, o único formato que a doc descreve): não vão com `botoes` nem com `cartao`. O clique chega só por webhook.
//
// Tudo aqui é regra de campo e de forma (sem rede). Quem monta a prévia usa `linhasDosBotoes` e `linhasDoCartao`: o dono da conta
// precisa ver o título e a URL de cada botão antes de dizer sim.

import * as z from "zod/v4";
import { montarComModelo } from "./mensagem-unica.ts";

export const MAXIMO_DE_BOTOES = 3;
export const MAXIMO_DO_TITULO_DO_BOTAO = 20;
export const MAXIMO_DO_TEXTO_COM_BOTOES = 640;
/** 0.10.0: quick replies (doc "Quick replies - Instagram API with Instagram Login"): até 13, título até 20 caracteres, só texto. */
export const MAXIMO_DE_RESPOSTAS_RAPIDAS = 13;
export const MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA = 20;
/** A doc não publica o teto do `payload`; usa o da Messaging API da Meta (1.000 caracteres). */
export const MAXIMO_DO_PAYLOAD = 1_000;
export const MAXIMO_DE_ELEMENTOS_DO_CARTAO = 10;
export const MAXIMO_DO_TITULO_DO_CARTAO = 80;
export const MAXIMO_DO_SUBTITULO_DO_CARTAO = 80;
/** Uma URL até este tamanho (a da Meta não tem teto publicado; isto só evita lixo). */
const MAXIMO_DA_URL = 2_000;

export interface Botao {
  titulo: string;
  url: string;
}

/** Um elemento do cartão. `link` é a ação ao tocar no cartão (`default_action` da Meta). */
export interface ElementoDeCartao {
  titulo: string;
  subtitulo?: string;
  imagem?: string;
  link?: string;
  botoes?: Botao[];
}

/** O que vai ao anexo da mensagem, como a Meta recebe. */
export interface BotaoDaMeta {
  type: "web_url";
  url: string;
  title: string;
}
export interface PayloadDeBotoes {
  template_type: "button";
  text: string;
  buttons: BotaoDaMeta[];
}
export interface ElementoDaMeta {
  title: string;
  subtitle?: string;
  image_url?: string;
  default_action?: { type: "web_url"; url: string };
  buttons?: BotaoDaMeta[];
}
export interface PayloadDeCartao {
  template_type: "generic";
  elements: ElementoDaMeta[];
}
export interface MensagemComModelo {
  attachment: { type: "template"; payload: PayloadDeBotoes | PayloadDeCartao };
}

/** 0.10.0: uma resposta rápida como o servidor a guarda (`payload` é o que o webhook devolve ao clicar; sem ele vale o título). */
export interface RespostaRapida {
  titulo: string;
  payload: string;
}
export interface RespostaRapidaDaMeta {
  content_type: "text";
  title: string;
  payload: string;
}
/** `message` de texto simples, com ou sem respostas rápidas. */
export interface MensagemDeTexto {
  text: string;
  quick_replies?: RespostaRapidaDaMeta[];
}

/** O que a ferramenta recebe (e o que a autorização guarda): botões OU cartão, nunca os dois. */
export interface Enfeites {
  botoes?: Botao[] | undefined;
  cartao?: ElementoDeCartao[] | undefined;
  /** 0.10.0: respostas rápidas (quick replies) junto do texto. Não vale com `botoes` nem com `cartao`. */
  respostas_rapidas?: RespostaRapida[] | undefined;
  /** 0.10.0: as imagens do cartão já foram conferidas (abriram) antes do formulário: ele diz `imagem ✓`. */
  imagensConferidas?: boolean | undefined;
  /** 0.10.0: de onde veio cada imagem do cartão, quando era um arquivo do computador (a prévia desenha a foto dali). `null` = veio de um endereço. */
  arquivosDasImagens?: Array<string | null> | undefined;
}

// ---- os esquemas das ferramentas (só a forma; as regras e as frases estão nas funções abaixo) ----

// Esquemas frouxos de propósito (sem `.max` e sem `strictObject`): quem confere é `conferirEnfeites`, que diz o problema em português simples.
export const BotaoSchema = z.looseObject({
  titulo: z.string().describe(`Texto do botão, até ${MAXIMO_DO_TITULO_DO_BOTAO} caracteres`),
  url: z.string().describe("Endereço https que o botão abre"),
});

export const BotoesSchema = z.array(BotaoSchema);

export const ElementoDeCartaoSchema = z.looseObject({
  titulo: z.string().describe(`Título do cartão, até ${MAXIMO_DO_TITULO_DO_CARTAO} caracteres`),
  subtitulo: z.string().optional().describe(`Opcional: subtítulo, até ${MAXIMO_DO_SUBTITULO_DO_CARTAO} caracteres`),
  imagem: z.string().optional().describe("Opcional: o caminho de um arquivo JPEG ou PNG do computador (até 8 MB; o servidor o sobe sozinho: nunca monte endereço do Uploadcare à mão) ou um endereço https de uma imagem"),
  link: z.string().optional().describe("Opcional: endereço https que abre ao tocar no cartão"),
  botoes: BotoesSchema.optional().describe(`Opcional: de 1 a ${MAXIMO_DE_BOTOES} botões com link`),
});

export const CartaoSchema = z.union([ElementoDeCartaoSchema, z.array(ElementoDeCartaoSchema)]);

export const RespostaRapidaSchema = z.looseObject({
  titulo: z.string().describe(`Texto do botão de resposta rápida, até ${MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA} caracteres`),
  payload: z.string().optional().describe(`Opcional: o que chega ao webhook quando a pessoa toca (até ${MAXIMO_DO_PAYLOAD.toLocaleString("pt-BR")} caracteres). Sem ele, vale o próprio título`),
});

export const RespostasRapidasSchema = z.array(RespostaRapidaSchema);

export const DESCRICAO_DAS_RESPOSTAS_RAPIDAS = `Opcional: de 1 a ${MAXIMO_DE_RESPOSTAS_RAPIDAS} respostas rápidas (quick replies) de texto, \`[{titulo, payload?}]\` (título até ${MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA} caracteres). Aparecem como botões abaixo do texto e somem quando a pessoa toca; o título tocado vira uma mensagem dela. O \`payload\` do toque só chega por webhook: com o webhook com fila ligado, leia com \`ig_eventos_recebidos\`. Só em DM e no privado; não vale com \`botoes\` nem \`cartao\`. Telefone e e-mail (\`user_phone_number\`, \`user_email\`) estão desligados no Instagram: são recusados`;

export const DESCRICAO_DOS_BOTOES = `Opcional: de 1 a ${MAXIMO_DE_BOTOES} botões com link, \`[{titulo, url}]\` (título até ${MAXIMO_DO_TITULO_DO_BOTAO} caracteres, URL https). O texto vai junto, acima dos botões (até ${MAXIMO_DO_TEXTO_COM_BOTOES} caracteres). Só em DM e no privado; não vale com \`cartao\``;
export const DESCRICAO_DO_CARTAO = `Opcional: um cartão com imagem, título e botões \`{titulo, subtitulo?, imagem?, link?, botoes?}\` (ou até ${MAXIMO_DE_ELEMENTOS_DO_CARTAO} cartões, num carrossel). A imagem é o caminho de um JPEG ou PNG do computador (use o caminho do arquivo: o servidor o sobe sozinho; nunca monte endereço do Uploadcare à mão) ou um endereço https. O cartão não tem texto de mensagem. Só em DM e no privado; não vale com \`botoes\``;

// ---- as regras ----

const letras = (t: string): number => [...t].length;

/** Uma URL https de verdade, sem usuário e senha. Lança a frase em português; `onde` diz de que campo se trata. */
export function conferirUrlHttps(bruta: unknown, onde: string): string {
  if (typeof bruta !== "string" || bruta.trim() === "") throw new Error(`${onde}: falta o endereço.`);
  const texto = bruta.trim();
  if (letras(texto) > MAXIMO_DA_URL) throw new Error(`${onde}: o endereço é grande demais (mais de ${MAXIMO_DA_URL.toLocaleString("pt-BR")} caracteres).`);
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new Error(`${onde}: "${texto.slice(0, 60)}" não é um endereço válido. Use um endereço completo que comece com https://.`);
  }
  if (url.protocol !== "https:") throw new Error(`${onde}: o endereço precisa começar com https:// (o Instagram não aceita ${url.protocol === "http:" ? "http://" : `${url.protocol}//`}).`);
  if (url.username !== "" || url.password !== "") throw new Error(`${onde}: o endereço não pode ter usuário e senha.`);
  if (url.hostname === "") throw new Error(`${onde}: o endereço não tem site.`);
  return texto;
}

function normalizarBotao(bruto: unknown, onde: string): Botao {
  if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) throw new Error(`${onde}: cada botão é um objeto com \`titulo\` e \`url\`.`);
  const b = bruto as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => k !== "titulo" && k !== "url");
  if (extra.length > 0) throw new Error(`${onde}: o botão só tem \`titulo\` e \`url\` (veio ${extra.map((k) => `\`${k}\``).join(", ")}). Só botão com link é aceito.`);
  if (typeof b.titulo !== "string" || b.titulo.trim() === "") throw new Error(`${onde}: o botão precisa de um título.`);
  const titulo = b.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DO_BOTAO) throw new Error(`${onde}: o título "${titulo}" tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_BOTAO}.`);
  return { titulo, url: conferirUrlHttps(b.url, `${onde}, URL`) };
}

/** Confere e limpa a lista de botões (de 1 a 3). `undefined` e `null` viram `undefined`. Lança a frase em português. */
export function normalizarBotoes(brutos: unknown, onde = "Botões"): Botao[] | undefined {
  if (brutos === undefined || brutos === null) return undefined;
  if (!Array.isArray(brutos) || brutos.length === 0) throw new Error(`${onde}: mande uma lista de 1 a ${MAXIMO_DE_BOTOES} botões, cada um com \`titulo\` e \`url\`.`);
  if (brutos.length > MAXIMO_DE_BOTOES) throw new Error(`${onde}: ${brutos.length} botões; o Instagram aceita no máximo ${MAXIMO_DE_BOTOES}.`);
  return brutos.map((b, i) => normalizarBotao(b, `${onde}, botão ${i + 1}`));
}

/** 0.10.0: o que `imagem` aceita além de https. Só as ferramentas que sobem a foto do computador (DM, privado e lote) ligam `imagemLocal`. */
export interface OpcoesDoCartao {
  imagemLocal?: boolean;
}

/** 0.10.0: parece caminho de arquivo do computador (e não um endereço da internet)? `file://` também vale. */
export function pareceCaminhoLocal(texto: string): boolean {
  const t = texto.trim();
  if (/^file:\/\//i.test(t)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return false;
  return t.startsWith("/") || t.startsWith("~") || t.startsWith("./") || t.startsWith("../") || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith("\\\\");
}

function normalizarElemento(bruto: unknown, onde: string, opcoes: OpcoesDoCartao = {}): ElementoDeCartao {
  if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) throw new Error(`${onde}: o cartão é um objeto com \`titulo\` e, se quiser, \`subtitulo\`, \`imagem\`, \`link\` e \`botoes\`.`);
  const e = bruto as Record<string, unknown>;
  const conhecidos = ["titulo", "subtitulo", "imagem", "link", "botoes"];
  const extra = Object.keys(e).filter((k) => !conhecidos.includes(k));
  if (extra.length > 0) throw new Error(`${onde}: campo desconhecido (${extra.map((k) => `\`${k}\``).join(", ")}). O cartão tem ${conhecidos.map((k) => `\`${k}\``).join(", ")}.`);
  if (typeof e.titulo !== "string" || e.titulo.trim() === "") throw new Error(`${onde}: o cartão precisa de um título.`);
  const titulo = e.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DO_CARTAO) throw new Error(`${onde}: o título tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_CARTAO}.`);
  const saida: ElementoDeCartao = { titulo };
  if (e.subtitulo !== undefined && e.subtitulo !== null) {
    if (typeof e.subtitulo !== "string") throw new Error(`${onde}: o subtítulo precisa ser texto.`);
    const subtitulo = e.subtitulo.trim();
    if (letras(subtitulo) > MAXIMO_DO_SUBTITULO_DO_CARTAO) throw new Error(`${onde}: o subtítulo tem ${letras(subtitulo)} caracteres; o máximo é ${MAXIMO_DO_SUBTITULO_DO_CARTAO}.`);
    if (subtitulo !== "") saida.subtitulo = subtitulo;
  }
  if (e.imagem !== undefined && e.imagem !== null && e.imagem !== "") {
    if (typeof e.imagem === "string" && pareceCaminhoLocal(e.imagem)) {
      if (!opcoes.imagemLocal) throw new Error(`${onde}, imagem: foto do computador só vale numa resposta com formulário (DM, privado ou lote). Aqui a imagem precisa ser um endereço que comece com https://.`);
      saida.imagem = e.imagem.trim();
    } else saida.imagem = conferirUrlHttps(e.imagem, `${onde}, imagem`);
  }
  if (e.link !== undefined && e.link !== null && e.link !== "") saida.link = conferirUrlHttps(e.link, `${onde}, link`);
  const botoes = normalizarBotoes(e.botoes, `${onde}, botões`);
  if (botoes) saida.botoes = botoes;
  // A Meta pede ao menos uma propriedade além do título.
  if (saida.subtitulo === undefined && saida.imagem === undefined && saida.link === undefined && saida.botoes === undefined) {
    throw new Error(`${onde}: o cartão precisa de mais que o título: ponha subtítulo, imagem, link ou botões.`);
  }
  return saida;
}

/** Confere e limpa o cartão (um objeto, ou uma lista de 1 a 10). Devolve sempre a lista. Lança a frase em português. */
export function normalizarCartao(bruto: unknown, onde = "Cartão", opcoes: OpcoesDoCartao = {}): ElementoDeCartao[] | undefined {
  if (bruto === undefined || bruto === null) return undefined;
  const lista = Array.isArray(bruto) ? bruto : [bruto];
  if (lista.length === 0) throw new Error(`${onde}: mande ao menos um cartão.`);
  if (lista.length > MAXIMO_DE_ELEMENTOS_DO_CARTAO) throw new Error(`${onde}: ${lista.length} cartões; o Instagram aceita no máximo ${MAXIMO_DE_ELEMENTOS_DO_CARTAO}.`);
  return lista.map((e, i) => normalizarElemento(e, lista.length === 1 ? onde : `${onde}, cartão ${i + 1}`, opcoes));
}

/** A frase de quando pedem resposta rápida de telefone ou e-mail (desligadas no Instagram). */
export const ERRO_DE_TELEFONE_OU_EMAIL =
  "Resposta rápida de telefone ou e-mail (`user_phone_number`, `user_email`) está desligada no Instagram desde 05/10/2026: a Meta não cria esse botão. Use uma resposta rápida de texto, ou peça à pessoa que escreva o telefone ou o e-mail na conversa. Nada foi enviado.";

const TIPOS_DE_CONTATO = new Set(["user_phone_number", "user_email", "telefone", "phone", "email", "e-mail", "phone_number"]);
const TIPOS_DE_TEXTO = new Set(["text", "texto"]);

function normalizarRespostaRapida(bruta: unknown, onde: string): RespostaRapida {
  if (typeof bruta !== "object" || bruta === null || Array.isArray(bruta)) throw new Error(`${onde}: cada resposta rápida é um objeto com \`titulo\` e, se quiser, \`payload\`.`);
  const r = bruta as Record<string, unknown>;
  for (const campo of ["tipo", "content_type"]) {
    const valor = r[campo];
    if (valor === undefined || valor === null) continue;
    const t = typeof valor === "string" ? valor.trim().toLowerCase() : "";
    if (TIPOS_DE_CONTATO.has(t)) throw new Error(`${onde}: ${ERRO_DE_TELEFONE_OU_EMAIL}`);
    if (!TIPOS_DE_TEXTO.has(t)) throw new Error(`${onde}: só resposta rápida de texto é aceita (\`content_type: "text"\`).`);
  }
  const extra = Object.keys(r).filter((k) => !["titulo", "payload", "tipo", "content_type"].includes(k));
  if (extra.length > 0) throw new Error(`${onde}: a resposta rápida só tem \`titulo\` e \`payload\` (veio ${extra.map((k) => `\`${k}\``).join(", ")}).`);
  if (typeof r.titulo !== "string" || r.titulo.trim() === "") throw new Error(`${onde}: a resposta rápida precisa de um título.`);
  const titulo = r.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA) throw new Error(`${onde}: o título "${titulo}" tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA}.`);
  let payload = titulo;
  if (r.payload !== undefined && r.payload !== null) {
    if (typeof r.payload !== "string" || r.payload.trim() === "") throw new Error(`${onde}: o \`payload\` precisa ser um texto (ou tire o campo: então vale o título).`);
    payload = r.payload;
    if (letras(payload) > MAXIMO_DO_PAYLOAD) throw new Error(`${onde}: o \`payload\` tem ${letras(payload)} caracteres; o máximo é ${MAXIMO_DO_PAYLOAD.toLocaleString("pt-BR")}.`);
  }
  return { titulo, payload };
}

/** 0.10.0: confere e limpa as respostas rápidas (de 1 a 13, títulos diferentes). `undefined` e `null` viram `undefined`. Lança a frase em português. */
export function normalizarRespostasRapidas(brutas: unknown, onde = "Respostas rápidas"): RespostaRapida[] | undefined {
  if (brutas === undefined || brutas === null) return undefined;
  if (!Array.isArray(brutas) || brutas.length === 0) throw new Error(`${onde}: mande uma lista de 1 a ${MAXIMO_DE_RESPOSTAS_RAPIDAS} respostas rápidas, cada uma com \`titulo\` e, se quiser, \`payload\`.`);
  if (brutas.length > MAXIMO_DE_RESPOSTAS_RAPIDAS) throw new Error(`${onde}: ${brutas.length} respostas rápidas; o Instagram aceita no máximo ${MAXIMO_DE_RESPOSTAS_RAPIDAS}.`);
  const lista = brutas.map((b, i) => normalizarRespostaRapida(b, `${onde}, resposta ${i + 1}`));
  const vistos = new Set<string>();
  for (const r of lista) {
    const chave = r.titulo.toLowerCase();
    if (vistos.has(chave)) throw new Error(`${onde}: o título "${r.titulo}" aparece duas vezes.`);
    vistos.add(chave);
  }
  return lista;
}

/**
 * Confere os campos juntos: cada um nas suas regras e, no máximo, um deles (botões, cartão ou respostas rápidas). Devolve só o que veio.
 * Lança a frase em português.
 */
export function conferirEnfeites(bruto: { botoes?: unknown; cartao?: unknown; respostas_rapidas?: unknown }, opcoes: OpcoesDoCartao = {}): Enfeites {
  const botoes = normalizarBotoes(bruto.botoes);
  const cartao = normalizarCartao(bruto.cartao, "Cartão", opcoes);
  const respostasRapidas = normalizarRespostasRapidas(bruto.respostas_rapidas);
  if (botoes && cartao) throw new Error("Mande `botoes` OU `cartao`, não os dois: o Instagram aceita um modelo por mensagem. Para ter botões no cartão, ponha-os dentro do `cartao`.");
  if (respostasRapidas && (botoes || cartao)) throw new Error(`Mande \`respostas_rapidas\` OU ${botoes ? "`botoes`" : "`cartao`"}, não os dois: a doc da Meta só descreve resposta rápida numa mensagem de texto simples, sem botões nem cartão.`);
  return { ...(botoes ? { botoes } : {}), ...(cartao ? { cartao } : {}), ...(respostasRapidas ? { respostas_rapidas: respostasRapidas } : {}) };
}

/** Tem botões, cartão ou respostas rápidas? */
export const temEnfeite = (e: Enfeites): boolean => e.botoes !== undefined || e.cartao !== undefined || e.respostas_rapidas !== undefined;

/** A frase de quando pedem botão ou cartão numa resposta pública a comentário. */
export const ERRO_DE_BOTAO_EM_COMENTARIO =
  "Resposta pública a comentário não aceita botão nem cartão: o Instagram só mostra isso em DM. Para mandar um botão com link, use a DM (ig_responder_dm) ou a resposta no privado (ig_responder_no_privado). Nada foi enviado.";

/** 0.10.0: a frase de quando pedem resposta rápida numa resposta pública a comentário. */
export const ERRO_DE_RESPOSTA_RAPIDA_EM_COMENTARIO =
  "Resposta pública a comentário não aceita resposta rápida: o Instagram só mostra isso em DM. Para mandar respostas rápidas, use a DM (ig_responder_dm) ou a resposta no privado (ig_responder_no_privado). Nada foi enviado.";

/** Recusa `botoes`, `cartao` ou `respostas_rapidas` numa resposta pública. `quem` é o item, quando há vários ("Item 2"). */
export function recusarEnfeitesEmComentario(bruto: { botoes?: unknown; cartao?: unknown; respostas_rapidas?: unknown }, quem?: string): void {
  const frase = bruto.botoes !== undefined || bruto.cartao !== undefined ? ERRO_DE_BOTAO_EM_COMENTARIO : bruto.respostas_rapidas !== undefined ? ERRO_DE_RESPOSTA_RAPIDA_EM_COMENTARIO : undefined;
  if (frase !== undefined) throw new Error(quem ? `${quem}: ${frase}` : frase);
}

/** O texto que vai acima dos botões cabe? (640 caracteres, e não vazio). Lança a frase em português. */
export function conferirTextoComBotoes(texto: string): void {
  if (texto.trim() === "") throw new Error("O texto está vazio: com botões, o texto aparece acima deles.");
  const n = letras(texto);
  if (n > MAXIMO_DO_TEXTO_COM_BOTOES) throw new Error(`Texto grande demais para uma mensagem com botões: ${n} caracteres (o limite do Instagram é ${MAXIMO_DO_TEXTO_COM_BOTOES}). Encurte e tente de novo. Nada foi enviado.`);
}

// ---- montar o que a Meta recebe ----

const paraBotaoDaMeta = (b: Botao): BotaoDaMeta => ({ type: "web_url", url: b.url, title: b.titulo });

/** `message` de um modelo "button": o texto e os botões. */
export function mensagemComBotoes(texto: string, botoes: readonly Botao[]): MensagemComModelo {
  return { attachment: { type: "template", payload: { template_type: "button", text: texto, buttons: botoes.map(paraBotaoDaMeta) } } };
}

/** `message` de um modelo "generic": os elementos do cartão. */
export function mensagemComCartao(cartao: readonly ElementoDeCartao[]): MensagemComModelo {
  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "generic",
        elements: cartao.map((e) => ({
          title: e.titulo,
          ...(e.subtitulo !== undefined ? { subtitle: e.subtitulo } : {}),
          ...(e.imagem !== undefined ? { image_url: e.imagem } : {}),
          ...(e.link !== undefined ? { default_action: { type: "web_url" as const, url: e.link } } : {}),
          ...(e.botoes !== undefined ? { buttons: e.botoes.map(paraBotaoDaMeta) } : {}),
        })),
      },
    },
  };
}

/** 0.10.0: `message` de texto com respostas rápidas (`text` + `quick_replies`, só `content_type: "text"`). */
export function mensagemComRespostasRapidas(texto: string, respostas: readonly RespostaRapida[]): MensagemDeTexto {
  return { text: texto, quick_replies: respostas.map((r) => ({ content_type: "text" as const, title: r.titulo, payload: r.payload })) };
}

/** A mensagem inteira (texto simples, texto com respostas rápidas, botões ou cartão) a partir do texto e dos enfeites. */
export function montarMensagem(texto: string, enfeites: Enfeites): MensagemDeTexto | MensagemComModelo {
  if (enfeites.cartao) return mensagemComCartao(enfeites.cartao);
  if (enfeites.botoes) return mensagemComBotoes(texto, enfeites.botoes);
  if (enfeites.respostas_rapidas) return mensagemComRespostasRapidas(texto, enfeites.respostas_rapidas);
  return { text: texto };
}

/** Este `message` é um modelo (botões ou cartão)? */
export const ehMensagemComModelo = (message: unknown): message is MensagemComModelo => typeof message === "object" && message !== null && "attachment" in message && (message as MensagemComModelo).attachment?.type === "template";

/** O texto de um `message`: o `text` simples ou o `text` do modelo de botões; vazio no cartão e em outros anexos. */
export function textoDaMensagem(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  if ("text" in message && typeof (message as { text: unknown }).text === "string") return (message as { text: string }).text;
  if (ehMensagemComModelo(message) && message.attachment.payload.template_type === "button") return message.attachment.payload.text;
  return "";
}

/** Os enfeites de um `message` já montado (para refazer o corpo com outro texto sem perder os botões). */
export function enfeitesDaMensagem(message: unknown): Enfeites {
  if (!ehMensagemComModelo(message)) {
    const rapidas = (message as MensagemDeTexto | null | undefined)?.quick_replies;
    return Array.isArray(rapidas) && rapidas.length > 0 ? { respostas_rapidas: rapidas.map((r) => ({ titulo: r.title, payload: r.payload })) } : {};
  }
  const p = message.attachment.payload;
  const doMeta = (b: BotaoDaMeta): Botao => ({ titulo: b.title, url: b.url });
  if (p.template_type === "button") return { botoes: p.buttons.map(doMeta) };
  return {
    cartao: p.elements.map((e) => ({
      titulo: e.title,
      ...(e.subtitle !== undefined ? { subtitulo: e.subtitle } : {}),
      ...(e.image_url !== undefined ? { imagem: e.image_url } : {}),
      ...(e.default_action !== undefined ? { link: e.default_action.url } : {}),
      ...(e.buttons !== undefined ? { botoes: e.buttons.map(doMeta) } : {}),
    })),
  };
}

/** Os enfeites que uma autorização guardou (`null` = não tem). */
export const enfeitesDe = (guardado: { botoes: Botao[] | null; cartao: ElementoDeCartao[] | null; respostas_rapidas?: RespostaRapida[] | null | undefined }): Enfeites => ({
  ...(guardado.botoes ? { botoes: guardado.botoes } : {}),
  ...(guardado.cartao ? { cartao: guardado.cartao } : {}),
  ...(guardado.respostas_rapidas ? { respostas_rapidas: guardado.respostas_rapidas } : {}),
});

// ---- {nome} no cartão e no texto ----

/** O cartão tem {nome} em algum título ou subtítulo? (Aí é preciso ler o primeiro nome do perfil.) */
export const cartaoUsaNome = (cartao: readonly ElementoDeCartao[]): boolean => cartao.some((e) => e.titulo.includes("{nome}") || (e.subtitulo ?? "").includes("{nome}"));

/**
 * Troca `{nome}` nos títulos e subtítulos do cartão pelo primeiro nome (sem nome, o marcador some com a vírgula ao lado) e confere
 * os limites de novo no texto montado. Lança a frase em português.
 */
export function montarCartaoDaPessoa(cartao: readonly ElementoDeCartao[], nome: string | null | undefined): ElementoDeCartao[] {
  const pessoa = { usuario: null, nome };
  return cartao.map((e, i) => {
    const onde = cartao.length === 1 ? "Cartão" : `Cartão ${i + 1}`;
    const titulo = montarComModelo(e.titulo, pessoa).trim();
    if (titulo === "") throw new Error(`${onde}: sem o nome, o título ficou vazio.`);
    if (letras(titulo) > MAXIMO_DO_TITULO_DO_CARTAO) throw new Error(`${onde}: o título montado tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_CARTAO}.`);
    const subtitulo = e.subtitulo !== undefined ? montarComModelo(e.subtitulo, pessoa).trim() : "";
    if (letras(subtitulo) > MAXIMO_DO_SUBTITULO_DO_CARTAO) throw new Error(`${onde}: o subtítulo montado tem ${letras(subtitulo)} caracteres; o máximo é ${MAXIMO_DO_SUBTITULO_DO_CARTAO}.`);
    const montado: ElementoDeCartao = { titulo, ...(subtitulo !== "" ? { subtitulo } : {}), ...(e.imagem !== undefined ? { imagem: e.imagem } : {}), ...(e.link !== undefined ? { link: e.link } : {}), ...(e.botoes !== undefined ? { botoes: e.botoes } : {}) };
    if (montado.subtitulo === undefined && montado.imagem === undefined && montado.link === undefined && montado.botoes === undefined) throw new Error(`${onde}: sem o nome, sobrou só o título.`);
    return montado;
  });
}

// ---- o que o dono lê na prévia (formulário, cartão e janela do Mac) ----

/** `"Ver aula" → https://…`: o título e a URL inteira, para o dono conferir para onde cada botão leva. */
export const linhaDoBotao = (b: Botao): string => `"${b.titulo}" → ${b.url}`;

export function linhasDosBotoes(botoes: readonly Botao[]): string[] {
  return [botoes.length === 1 ? "Botão:" : "Botões:", ...botoes.map((b) => `- ${linhaDoBotao(b)}`)];
}

/** 0.10.0: o endereço como o dono o lê no formulário: o site e o começo do caminho, até ~30 caracteres, com "…" quando corta. A prévia mostra o inteiro. */
export function enderecoCurto(url: string, max = 30): string {
  let texto = url;
  try {
    const u = new URL(url);
    texto = `${u.host.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    // não é endereço: mostra como veio
  }
  const l = [...texto];
  return l.length > max ? `${l.slice(0, max - 1).join("")}…` : texto;
}

/**
 * 0.10.0: uma linha curta por cartão, como o dono a lê no formulário: `1. Curso de IA · Turma de janeiro · imagem ✓ · botão "Ver site" → google.com/curso`.
 * `imagensConferidas`: as imagens foram conferidas (abriram) antes do formulário: aí é `imagem ✓`; sem isso, só `com imagem`.
 */
export function linhasDoCartao(cartao: readonly ElementoDeCartao[], imagensConferidas = false): string[] {
  const linhas: string[] = [cartao.length === 1 ? "Cartão:" : `Cartão (${cartao.length} itens, a pessoa desliza para o lado):`];
  for (const [i, e] of cartao.entries()) {
    const partes = [e.titulo];
    if (e.subtitulo !== undefined) partes.push(e.subtitulo);
    if (e.imagem !== undefined) partes.push(imagensConferidas ? "imagem ✓" : "com imagem");
    if (e.link !== undefined) partes.push(`ao tocar → ${enderecoCurto(e.link)}`);
    const botoes = e.botoes ?? [];
    if (botoes.length > 0) partes.push(`${botoes.length === 1 ? "botão" : "botões"} ${botoes.map((b) => `"${b.titulo}" → ${enderecoCurto(b.url)}`).join(", ")}`);
    linhas.push(`${cartao.length === 1 ? "- " : `${i + 1}. `}${partes.join(" · ")}`);
  }
  return linhas;
}

/** 0.10.0: as respostas rápidas em linhas: o título de cada uma (o payload só chega ao webhook, e vai à frente quando difere do título). */
export function linhasDasRespostasRapidas(respostas: readonly RespostaRapida[]): string[] {
  return [respostas.length === 1 ? "Resposta rápida:" : "Respostas rápidas:", ...respostas.map((r) => `- "${r.titulo}"${r.payload !== r.titulo ? ` (payload: ${r.payload})` : ""}`)];
}

/** Os botões, o cartão ou as respostas rápidas em linhas, na ordem em que o dono lê. Vazio sem nenhum. */
export function linhasDosEnfeites(enfeites: Enfeites): string[] {
  if (enfeites.botoes) return linhasDosBotoes(enfeites.botoes);
  if (enfeites.cartao) return linhasDoCartao(enfeites.cartao, enfeites.imagensConferidas === true);
  if (enfeites.respostas_rapidas) return linhasDasRespostasRapidas(enfeites.respostas_rapidas);
  return [];
}

/** Uma linha só do que vai a mais, para frases curtas ("com 2 botões", "com cartão"). */
export function resumoDosEnfeites(enfeites: Enfeites): string {
  if (enfeites.botoes) return `com ${enfeites.botoes.length === 1 ? "1 botão" : `${enfeites.botoes.length} botões`}`;
  if (enfeites.cartao) return enfeites.cartao.length === 1 ? "com cartão" : `com cartão de ${enfeites.cartao.length} itens`;
  if (enfeites.respostas_rapidas) return `com ${enfeites.respostas_rapidas.length === 1 ? "1 resposta rápida" : `${enfeites.respostas_rapidas.length} respostas rápidas`}`;
  return "";
}
