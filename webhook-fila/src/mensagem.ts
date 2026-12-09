// A mensagem que uma regra manda: texto simples, texto com botões (modelo "button"), cartão (modelo "generic") ou texto com
// respostas rápidas. É a mesma lógica e o mesmo JSON que o conector (mcp/src/botoes-e-cartao.ts) manda pela Messaging API do
// Instagram, copiada e adaptada aqui: o Worker não importa nada de mcp/ e valida tudo de novo (não confia no cliente).
// Tudo aqui é regra de campo e de forma, sem rede. Quem erra lança `ErroDeRegra`, com a frase em português.

export class ErroDeRegra extends Error {
  override name = "ErroDeRegra";
}

export const MAXIMO_DE_BOTOES = 3;
export const MAXIMO_DO_TITULO_DO_BOTAO = 20;
export const MAXIMO_DO_TEXTO_COM_BOTOES = 640;
/** Texto simples (e texto com respostas rápidas): 1.000 bytes em UTF-8, o teto da Send API. */
export const LIMITE_DE_TEXTO_EM_BYTES = 1000;
export const MAXIMO_DE_RESPOSTAS_RAPIDAS = 13;
export const MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA = 20;
export const MAXIMO_DO_PAYLOAD = 1_000;
export const MAXIMO_DE_ELEMENTOS_DO_CARTAO = 10;
export const MAXIMO_DO_TITULO_DO_CARTAO = 80;
export const MAXIMO_DO_SUBTITULO_DO_CARTAO = 80;
const MAXIMO_DA_URL = 2_000;

export interface Botao {
  titulo: string;
  url: string;
}

export interface ElementoDeCartao {
  titulo: string;
  subtitulo?: string;
  imagem?: string;
  link?: string;
  botoes?: Botao[];
}

export interface RespostaRapida {
  titulo: string;
  payload: string;
}

/** A ação de uma regra que manda mensagem (ou `so_marcar`, que não manda nada). */
export interface Acao {
  texto?: string;
  botoes?: Botao[];
  cartao?: ElementoDeCartao[];
  respostas_rapidas?: RespostaRapida[];
  so_marcar?: true;
}

/** A ação de uma regra de comentário: a mensagem no privado e/ou de 1 a 5 respostas públicas (uma é sorteada a cada vez). */
export interface AcaoDeComentario {
  privado?: Acao;
  publico?: string[];
}

export const MAXIMO_DE_RESPOSTAS_PUBLICAS = 5;
/** O comentário do Instagram aceita até 2.200 caracteres. */
export const MAXIMO_DA_RESPOSTA_PUBLICA = 2_200;

const letras = (t: string): number => [...t].length;
const bytes = (t: string): number => new TextEncoder().encode(t).length;
const ehObjeto = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const chaves = (o: Record<string, unknown>, aceitas: readonly string[]): string[] => Object.keys(o).filter((k) => !aceitas.includes(k));
const crases = (ks: string[]): string => ks.map((k) => `\`${k}\``).join(", ");

/** Uma URL https de verdade, sem usuário e senha. `onde` diz de que campo se trata. */
export function conferirUrlHttps(bruta: unknown, onde: string): string {
  if (typeof bruta !== "string" || bruta.trim() === "") throw new ErroDeRegra(`${onde}: falta o endereço.`);
  const texto = bruta.trim();
  if (letras(texto) > MAXIMO_DA_URL) throw new ErroDeRegra(`${onde}: o endereço é grande demais (mais de ${MAXIMO_DA_URL} caracteres).`);
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErroDeRegra(`${onde}: "${texto.slice(0, 60)}" não é um endereço válido. Use um endereço completo que comece com https://.`);
  }
  if (url.protocol !== "https:") throw new ErroDeRegra(`${onde}: o endereço precisa começar com https://.`);
  if (url.username !== "" || url.password !== "") throw new ErroDeRegra(`${onde}: o endereço não pode ter usuário e senha.`);
  if (url.hostname === "") throw new ErroDeRegra(`${onde}: o endereço não tem site.`);
  return texto;
}

function normalizarBotao(bruto: unknown, onde: string): Botao {
  if (!ehObjeto(bruto)) throw new ErroDeRegra(`${onde}: cada botão é um objeto com \`titulo\` e \`url\`.`);
  const extra = chaves(bruto, ["titulo", "url"]);
  if (extra.length > 0) throw new ErroDeRegra(`${onde}: o botão só tem \`titulo\` e \`url\` (veio ${crases(extra)}).`);
  if (typeof bruto.titulo !== "string" || bruto.titulo.trim() === "") throw new ErroDeRegra(`${onde}: o botão precisa de um título.`);
  const titulo = bruto.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DO_BOTAO) throw new ErroDeRegra(`${onde}: o título "${titulo}" tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_BOTAO}.`);
  return { titulo, url: conferirUrlHttps(bruto.url, `${onde}, URL`) };
}

export function normalizarBotoes(brutos: unknown, onde = "Botões"): Botao[] | undefined {
  if (brutos === undefined || brutos === null) return undefined;
  if (!Array.isArray(brutos) || brutos.length === 0) throw new ErroDeRegra(`${onde}: mande uma lista de 1 a ${MAXIMO_DE_BOTOES} botões, cada um com \`titulo\` e \`url\`.`);
  if (brutos.length > MAXIMO_DE_BOTOES) throw new ErroDeRegra(`${onde}: ${brutos.length} botões; o Instagram aceita no máximo ${MAXIMO_DE_BOTOES}.`);
  return brutos.map((b, i) => normalizarBotao(b, `${onde}, botão ${i + 1}`));
}

function normalizarElemento(bruto: unknown, onde: string): ElementoDeCartao {
  if (!ehObjeto(bruto)) throw new ErroDeRegra(`${onde}: o cartão é um objeto com \`titulo\` e, se quiser, \`subtitulo\`, \`imagem\`, \`link\` e \`botoes\`.`);
  const conhecidos = ["titulo", "subtitulo", "imagem", "link", "botoes"];
  const extra = chaves(bruto, conhecidos);
  if (extra.length > 0) throw new ErroDeRegra(`${onde}: campo desconhecido (${crases(extra)}). O cartão tem ${crases(conhecidos)}.`);
  if (typeof bruto.titulo !== "string" || bruto.titulo.trim() === "") throw new ErroDeRegra(`${onde}: o cartão precisa de um título.`);
  const titulo = bruto.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DO_CARTAO) throw new ErroDeRegra(`${onde}: o título tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DO_CARTAO}.`);
  const saida: ElementoDeCartao = { titulo };
  if (bruto.subtitulo !== undefined && bruto.subtitulo !== null) {
    if (typeof bruto.subtitulo !== "string") throw new ErroDeRegra(`${onde}: o subtítulo precisa ser texto.`);
    const subtitulo = bruto.subtitulo.trim();
    if (letras(subtitulo) > MAXIMO_DO_SUBTITULO_DO_CARTAO) throw new ErroDeRegra(`${onde}: o subtítulo tem ${letras(subtitulo)} caracteres; o máximo é ${MAXIMO_DO_SUBTITULO_DO_CARTAO}.`);
    if (subtitulo !== "") saida.subtitulo = subtitulo;
  }
  if (bruto.imagem !== undefined && bruto.imagem !== null && bruto.imagem !== "") saida.imagem = conferirUrlHttps(bruto.imagem, `${onde}, imagem`);
  if (bruto.link !== undefined && bruto.link !== null && bruto.link !== "") saida.link = conferirUrlHttps(bruto.link, `${onde}, link`);
  const botoes = normalizarBotoes(bruto.botoes, `${onde}, botões`);
  if (botoes) saida.botoes = botoes;
  if (saida.subtitulo === undefined && saida.imagem === undefined && saida.link === undefined && saida.botoes === undefined) {
    throw new ErroDeRegra(`${onde}: o cartão precisa de mais que o título: ponha subtítulo, imagem, link ou botões.`);
  }
  return saida;
}

/** O cartão (um objeto, ou uma lista de 1 a 10). Devolve sempre a lista. */
export function normalizarCartao(bruto: unknown, onde = "Cartão"): ElementoDeCartao[] | undefined {
  if (bruto === undefined || bruto === null) return undefined;
  const lista = Array.isArray(bruto) ? bruto : [bruto];
  if (lista.length === 0) throw new ErroDeRegra(`${onde}: mande ao menos um cartão.`);
  if (lista.length > MAXIMO_DE_ELEMENTOS_DO_CARTAO) throw new ErroDeRegra(`${onde}: ${lista.length} cartões; o Instagram aceita no máximo ${MAXIMO_DE_ELEMENTOS_DO_CARTAO}.`);
  return lista.map((e, i) => normalizarElemento(e, lista.length === 1 ? onde : `${onde}, cartão ${i + 1}`));
}

const TIPOS_DE_CONTATO = new Set(["user_phone_number", "user_email", "telefone", "phone", "email", "e-mail", "phone_number"]);

function normalizarRespostaRapida(bruta: unknown, onde: string): RespostaRapida {
  if (!ehObjeto(bruta)) throw new ErroDeRegra(`${onde}: cada resposta rápida é um objeto com \`titulo\` e, se quiser, \`payload\`.`);
  for (const campo of ["tipo", "content_type"]) {
    const valor = bruta[campo];
    if (valor === undefined || valor === null) continue;
    const t = typeof valor === "string" ? valor.trim().toLowerCase() : "";
    if (TIPOS_DE_CONTATO.has(t)) throw new ErroDeRegra(`${onde}: resposta rápida de telefone ou e-mail está desligada no Instagram. Use uma de texto.`);
    if (t !== "text" && t !== "texto") throw new ErroDeRegra(`${onde}: só resposta rápida de texto é aceita.`);
  }
  const extra = chaves(bruta, ["titulo", "payload", "tipo", "content_type"]);
  if (extra.length > 0) throw new ErroDeRegra(`${onde}: a resposta rápida só tem \`titulo\` e \`payload\` (veio ${crases(extra)}).`);
  if (typeof bruta.titulo !== "string" || bruta.titulo.trim() === "") throw new ErroDeRegra(`${onde}: a resposta rápida precisa de um título.`);
  const titulo = bruta.titulo.trim();
  if (letras(titulo) > MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA) throw new ErroDeRegra(`${onde}: o título "${titulo}" tem ${letras(titulo)} caracteres; o máximo é ${MAXIMO_DO_TITULO_DA_RESPOSTA_RAPIDA}.`);
  let payload = titulo;
  if (bruta.payload !== undefined && bruta.payload !== null) {
    if (typeof bruta.payload !== "string" || bruta.payload.trim() === "") throw new ErroDeRegra(`${onde}: o \`payload\` precisa ser um texto (ou tire o campo: então vale o título).`);
    payload = bruta.payload;
    if (letras(payload) > MAXIMO_DO_PAYLOAD) throw new ErroDeRegra(`${onde}: o \`payload\` tem ${letras(payload)} caracteres; o máximo é ${MAXIMO_DO_PAYLOAD}.`);
  }
  return { titulo, payload };
}

export function normalizarRespostasRapidas(brutas: unknown, onde = "Respostas rápidas"): RespostaRapida[] | undefined {
  if (brutas === undefined || brutas === null) return undefined;
  if (!Array.isArray(brutas) || brutas.length === 0) throw new ErroDeRegra(`${onde}: mande uma lista de 1 a ${MAXIMO_DE_RESPOSTAS_RAPIDAS} respostas rápidas, cada uma com \`titulo\` e, se quiser, \`payload\`.`);
  if (brutas.length > MAXIMO_DE_RESPOSTAS_RAPIDAS) throw new ErroDeRegra(`${onde}: ${brutas.length} respostas rápidas; o Instagram aceita no máximo ${MAXIMO_DE_RESPOSTAS_RAPIDAS}.`);
  const lista = brutas.map((b, i) => normalizarRespostaRapida(b, `${onde}, resposta ${i + 1}`));
  const vistos = new Set<string>();
  for (const r of lista) {
    const chave = r.titulo.toLowerCase();
    if (vistos.has(chave)) throw new ErroDeRegra(`${onde}: o título "${r.titulo}" aparece duas vezes.`);
    vistos.add(chave);
  }
  return lista;
}

/** Marcadores que o conector troca por nome e @ ({nome}, {usuario}): o Worker não os conhece e não manda a chave solta. */
function recusarMarcadores(texto: string, onde: string): void {
  if (/\{(nome|usuario)\}/i.test(texto)) throw new ErroDeRegra(`${onde}: {nome} e {usuario} não funcionam nas regras do webhook (o Worker não sabe o nome de quem escreveu). Tire o marcador do texto.`);
}

/**
 * A ação inteira de uma regra: ou `so_marcar` sozinho, ou uma mensagem (texto, e no máximo um entre botões, cartão e respostas
 * rápidas; o cartão não tem texto). Devolve só o que veio, limpo.
 */
export function normalizarAcao(bruta: unknown, onde = "Ação"): Acao {
  if (!ehObjeto(bruta)) throw new ErroDeRegra(`${onde}: mande um objeto com \`texto\` (e, se quiser, \`botoes\`, \`cartao\` ou \`respostas_rapidas\`) ou \`so_marcar: true\`.`);
  const extra = chaves(bruta, ["texto", "botoes", "cartao", "respostas_rapidas", "so_marcar"]);
  if (extra.length > 0) throw new ErroDeRegra(`${onde}: campo desconhecido (${crases(extra)}). A ação tem \`texto\`, \`botoes\`, \`cartao\`, \`respostas_rapidas\` ou \`so_marcar\`.`);
  const marcar = bruta.so_marcar;
  if (marcar !== undefined && marcar !== null && typeof marcar !== "boolean") throw new ErroDeRegra(`${onde}: \`so_marcar\` é verdadeiro ou falso.`);
  const botoes = normalizarBotoes(bruta.botoes, "Botões");
  const cartao = normalizarCartao(bruta.cartao, "Cartão");
  const rapidas = normalizarRespostasRapidas(bruta.respostas_rapidas, "Respostas rápidas");
  const temTexto = bruta.texto !== undefined && bruta.texto !== null;
  if (marcar === true) {
    if (temTexto || botoes || cartao || rapidas) throw new ErroDeRegra(`${onde}: com \`so_marcar\` a regra não responde: tire o texto, os botões, o cartão e as respostas rápidas.`);
    return { so_marcar: true };
  }
  if (botoes && cartao) throw new ErroDeRegra("Mande `botoes` OU `cartao`, não os dois: o Instagram aceita um modelo por mensagem.");
  if (rapidas && (botoes || cartao)) throw new ErroDeRegra("Mande `respostas_rapidas` OU botões/cartão, não os dois: a resposta rápida só vai numa mensagem de texto simples.");
  if (cartao) {
    if (temTexto) throw new ErroDeRegra(`${onde}: o cartão não tem texto de mensagem: tire o \`texto\` (ou troque o cartão por botões).`);
    return { cartao };
  }
  if (typeof bruta.texto !== "string" || bruta.texto.trim() === "") throw new ErroDeRegra(`${onde}: falta o \`texto\` da mensagem.`);
  const texto = bruta.texto;
  recusarMarcadores(texto, onde);
  if (botoes) {
    if (letras(texto) > MAXIMO_DO_TEXTO_COM_BOTOES) throw new ErroDeRegra(`${onde}: o texto com botões tem ${letras(texto)} caracteres; o limite do Instagram é ${MAXIMO_DO_TEXTO_COM_BOTOES}.`);
  } else if (bytes(texto) > LIMITE_DE_TEXTO_EM_BYTES) {
    throw new ErroDeRegra(`${onde}: o texto tem ${bytes(texto)} bytes; o limite do Instagram é ${LIMITE_DE_TEXTO_EM_BYTES}.`);
  }
  return { texto, ...(botoes ? { botoes } : {}), ...(rapidas ? { respostas_rapidas: rapidas } : {}) };
}

/** Dá para ver se a ação é a de comentário (`privado` e/ou `publico`) ou a de DM. */
export const ehAcaoDeComentario = (acao: Acao | AcaoDeComentario): acao is AcaoDeComentario => "privado" in acao || "publico" in acao;

/** A ação de uma regra de comentário. Lança `ErroDeRegra`. */
export function normalizarAcaoDeComentario(bruta: unknown): AcaoDeComentario {
  const exemplo = "mande `publico` (de 1 a 5 textos de resposta pública) e/ou `privado` (a mensagem no privado, com `texto` e, se quiser, `botoes`, `cartao` ou `respostas_rapidas`).";
  if (!ehObjeto(bruta)) throw new ErroDeRegra(`Ação: ${exemplo}`);
  const extra = chaves(bruta, ["privado", "publico"]);
  if (extra.length > 0) throw new ErroDeRegra(`Ação do comentário: campo desconhecido (${crases(extra)}). A ação tem \`privado\` e/ou \`publico\`.`);
  const temPrivado = bruta.privado !== undefined && bruta.privado !== null;
  const temPublico = bruta.publico !== undefined && bruta.publico !== null;
  if (!temPrivado && !temPublico) throw new ErroDeRegra(`Ação: ${exemplo}`);
  const saida: AcaoDeComentario = {};
  if (temPrivado) {
    if (ehObjeto(bruta.privado) && bruta.privado.so_marcar !== undefined) throw new ErroDeRegra("Ação, `privado`: `so_marcar` não existe para comentário. Mande o `texto` da mensagem.");
    saida.privado = normalizarAcao(bruta.privado, "Ação, `privado`");
  }
  if (temPublico) {
    const lista = bruta.publico;
    if (!Array.isArray(lista) || lista.length === 0) throw new ErroDeRegra(`Ação, \`publico\`: mande uma lista de 1 a ${MAXIMO_DE_RESPOSTAS_PUBLICAS} textos de resposta pública.`);
    if (lista.length > MAXIMO_DE_RESPOSTAS_PUBLICAS) throw new ErroDeRegra(`Ação, \`publico\`: ${lista.length} textos; o máximo é ${MAXIMO_DE_RESPOSTAS_PUBLICAS}.`);
    saida.publico = lista.map((t, i) => {
      const onde = `Ação, resposta pública ${i + 1}`;
      if (typeof t !== "string" || t.trim() === "") throw new ErroDeRegra(`${onde}: o texto está vazio.`);
      if (letras(t) > MAXIMO_DA_RESPOSTA_PUBLICA) throw new ErroDeRegra(`${onde}: o texto tem ${letras(t)} caracteres; o comentário aceita no máximo ${MAXIMO_DA_RESPOSTA_PUBLICA}.`);
      if (/\{nome\}/i.test(t)) throw new ErroDeRegra(`${onde}: {nome} não funciona aqui. Use {usuario}, que vira o @ de quem comentou.`);
      if ((t.match(/\{usuario\}/gi) ?? []).length > 1) throw new ErroDeRegra(`${onde}: {usuario} só pode aparecer uma vez.`);
      return t;
    });
  }
  return saida;
}

/** O texto da resposta pública: `{usuario}` vira o @ de quem comentou (sem o @ dele, "você"). */
export const montarRespostaPublica = (texto: string, usuario: string | null): string => texto.replace(/\{usuario\}/i, usuario ? `@${usuario}` : "você");

// ---- o que a Meta recebe ----

const paraBotaoDaMeta = (b: Botao) => ({ type: "web_url" as const, url: b.url, title: b.titulo });

/** O `message` do corpo do POST /me/messages, a partir da ação. Não serve para `so_marcar`. */
export function montarMensagem(acao: Acao): Record<string, unknown> {
  if (acao.cartao) {
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "generic",
          elements: acao.cartao.map((e) => ({
            title: e.titulo,
            ...(e.subtitulo !== undefined ? { subtitle: e.subtitulo } : {}),
            ...(e.imagem !== undefined ? { image_url: e.imagem } : {}),
            ...(e.link !== undefined ? { default_action: { type: "web_url", url: e.link } } : {}),
            ...(e.botoes !== undefined ? { buttons: e.botoes.map(paraBotaoDaMeta) } : {}),
          })),
        },
      },
    };
  }
  const texto = acao.texto ?? "";
  if (acao.botoes) return { attachment: { type: "template", payload: { template_type: "button", text: texto, buttons: acao.botoes.map(paraBotaoDaMeta) } } };
  if (acao.respostas_rapidas) return { text: texto, quick_replies: acao.respostas_rapidas.map((r) => ({ content_type: "text", title: r.titulo, payload: r.payload })) };
  return { text: texto };
}
