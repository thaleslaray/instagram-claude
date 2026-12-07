// 0.8.3: uma mensagem só para várias pessoas, e o nome no lugar do @.
//
// Tudo aqui é regra de texto (sem rede), menos `lerPrimeiroNome`, que lê o `name` do perfil de quem escreveu:
// `GET /{IGSID}?fields=name` (User Profile API do Instagram Messaging). A documentação da Meta diz que o campo pode vir nulo e
// que a chamada exige o consentimento da pessoa, que só existe depois de ela mandar mensagem. Comentário (IG Comment) só traz
// `from.id` e `username`, nunca o nome: em resposta a comentário e no privado não há nome, e `{nome}` some do texto.

import type { Contexto } from "./contexto.ts";

/** O marcador do primeiro nome da pessoa no modelo. */
export const MARCADOR_DO_NOME = "{nome}";
/** O marcador do @ da pessoa no modelo (faz sentido em resposta pública a comentário). */
export const MARCADOR_DO_ARROBA = "{usuario}";

/** Para onde o texto vai: muda o que o marcador `{usuario}` e o @ no começo significam. */
export type TipoDeDestino = "comentario" | "dm" | "privado";

/** Quem recebe: o @ (sem o `@`) e o primeiro nome, quando o perfil deu. */
export interface Pessoa {
  usuario: string | null;
  nome?: string | null | undefined;
}

const SAUDACOES = "oi|olá|ola|oie|opa|e aí|e ai|eae|eai|bom dia|boa tarde|boa noite|hey|hello|fala|salve";
const escaparRegex = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** O @ exato da pessoa, sem engolir um nome maior (`@fulano` dentro de `@fulano2`) nem o ponto final da frase (`@fulano.`). */
const FIM_DO_ARROBA = "(?![A-Za-z0-9_]|\\.[A-Za-z0-9_])";

/** O primeiro nome do campo `name` do perfil: o primeiro trecho, só letras, a primeira em maiúscula. `null` se não serve. */
export function primeiroNome(bruto: unknown): string | null {
  if (typeof bruto !== "string") return null;
  const primeiro = bruto.trim().split(/\s+/)[0] ?? "";
  // Só letras, acento, apóstrofo e hífen: nome é dado de terceiro e vai para dentro do texto enviado.
  const limpo = primeiro.replace(/[^\p{L}\p{M}'’-]/gu, "").slice(0, 40);
  const letras = [...limpo.replace(/[^\p{L}]/gu, "")];
  if (letras.length < 2) return null;
  const [inicial = "", ...resto] = [...limpo];
  return inicial.toLocaleUpperCase("pt-BR") + resto.join("");
}

// ---- A leitura do nome (uma por pessoa, com o espaçador de leitura; lembrada por alguns minutos) ----

const VALIDADE_DO_NOME_MS = 10 * 60_000;
const lembrados = new WeakMap<Contexto, Map<string, { nome: string | null; ate: number }>>();

/**
 * Lê o primeiro nome do perfil de quem escreveu. Uma chamada por pessoa (o resultado, inclusive "sem nome", fica lembrado por 10
 * minutos). Se a Meta recusar (sem consentimento, perfil sem nome), o resultado é `null`: o texto segue sem nome, e nunca cai para o @.
 */
export async function lerPrimeiroNome(ctx: Contexto, igsid: string, signal?: AbortSignal): Promise<string | null> {
  let guardados = lembrados.get(ctx);
  if (!guardados) {
    guardados = new Map();
    lembrados.set(ctx, guardados);
  }
  const antes = guardados.get(igsid);
  if (antes && antes.ate > Date.now()) return antes.nome;
  await ctx.espacador.esperar(signal);
  let nome: string | null = null;
  try {
    const perfil = await ctx.graph.get<{ name?: unknown }>(igsid, { fields: "name" }, signal ? { signal } : {});
    nome = primeiroNome(perfil.name);
  } catch (erro) {
    if (signal?.aborted) throw erro;
  }
  guardados.set(igsid, { nome, ate: Date.now() + VALIDADE_DO_NOME_MS });
  return nome;
}

// ---- Montar o texto de uma pessoa a partir do modelo ----

/** Tira o marcador que não tem valor, junto com a vírgula e o espaço ao lado. "Oi, {nome}!" vira "Oi!". */
function sumirMarcador(texto: string, marcador: string): string {
  const m = escaparRegex(marcador);
  const noComeco = texto.trimStart().startsWith(marcador);
  let t = texto.replace(new RegExp(`\\s*,\\s*${m}`, "g"), "").replace(new RegExp(`\\s+${m}`, "g"), "").replace(new RegExp(`${m}\\s*,\\s*`, "g"), "").replace(new RegExp(`${m}\\s*`, "g"), "");
  t = t.trim();
  return noComeco && t !== "" ? t.charAt(0).toLocaleUpperCase("pt-BR") + t.slice(1) : t;
}

/** Troca `{nome}` e `{usuario}` (e `@{usuario}`) pelos dados da pessoa. Sem o dado, o marcador some junto com a vírgula e o espaço vizinhos. */
export function montarComModelo(modelo: string, pessoa: Pessoa): string {
  let t = modelo;
  if (!pessoa.nome) t = sumirMarcador(t, MARCADOR_DO_NOME);
  if (!pessoa.usuario) t = sumirMarcador(t.replaceAll(`@${MARCADOR_DO_ARROBA}`, MARCADOR_DO_ARROBA), MARCADOR_DO_ARROBA);
  // Uma passada só: um marcador que viesse dentro de um nome não é trocado de novo.
  return t.replace(/@?\{usuario\}|\{nome\}/g, (achado) => (achado === MARCADOR_DO_NOME ? (pessoa.nome ?? "") : `@${pessoa.usuario ?? ""}`));
}

const REGEX_SAUDACAO_COM_ARROBA = (usuario: string): RegExp => new RegExp(`^(?<s>(?:${SAUDACOES})(?![\\p{L}]))(?:\\s*,\\s*|\\s+)@${escaparRegex(usuario)}${FIM_DO_ARROBA}`, "iu");

/** O texto começa com uma saudação seguida do @ da pessoa ("Oi @fulano!", "Olá, @fulano,")? */
export const comecaComSaudacaoEArroba = (texto: string, usuario: string | null | undefined): boolean => (usuario ? REGEX_SAUDACAO_COM_ARROBA(usuario).test(texto) : false);

/**
 * DM nunca começa com o @ da pessoa: "Oi @fulano!" vira "Oi, Fulano!" (ou "Oi!" se não há nome). Só o começo do texto; o resto não muda.
 */
export function corrigirSaudacaoComArroba(texto: string, usuario: string | null | undefined, nome: string | null | undefined): string {
  if (!usuario) return texto;
  const m = REGEX_SAUDACAO_COM_ARROBA(usuario).exec(texto);
  if (!m) return texto;
  const saudacao = m.groups!.s!;
  return `${saudacao}${nome ? `, ${nome}` : ""}${texto.slice(m[0].length)}`;
}

/**
 * O texto final de UMA pessoa a partir do modelo: os marcadores trocados e, em DM e no privado, nada de @ colado na saudação do começo.
 * É a única função que monta; a ferramenta, o lote e a volta do formulário usam esta.
 */
export function montarTextoDaPessoa(tipo: TipoDeDestino, modelo: string, pessoa: Pessoa): string {
  const texto = montarComModelo(modelo, pessoa);
  return tipo === "comentario" ? texto : corrigirSaudacaoComArroba(texto, pessoa.usuario, pessoa.nome);
}

// ---- Detecção: os textos de todos são o mesmo, mudando só o @ e o nome? ----

const MARCA_DO_ARROBA = "\u0001";
const MARCA_DO_NOME = "\u0002";

/** O texto de uma pessoa virando modelo: o @ dela (com ou sem `@`) e o primeiro nome dela viram marcadores. */
function paraModelo(tipo: TipoDeDestino, texto: string, pessoa: Pessoa): string {
  let t = texto;
  if (pessoa.usuario) t = t.replace(new RegExp(`(?<![A-Za-z0-9_.@])@?${escaparRegex(pessoa.usuario)}${FIM_DO_ARROBA}`, "giu"), MARCA_DO_ARROBA);
  if (pessoa.nome) t = t.replace(new RegExp(`(?<![\\p{L}])${escaparRegex(pessoa.nome)}(?![\\p{L}])`, "giu"), MARCA_DO_NOME);
  t = t.replaceAll(MARCA_DO_ARROBA, tipo === "comentario" ? MARCADOR_DO_ARROBA : MARCADOR_DO_NOME).replaceAll(MARCA_DO_NOME, MARCADOR_DO_NOME);
  // Vocativo: "Oi {nome}!" vira "Oi, {nome}!" (só a saudação do começo).
  return tipo === "comentario" ? t : t.replace(new RegExp(`^(${SAUDACOES})(?![\\p{L}])\\s+(?=\\{nome\\})`, "iu"), (_, s: string) => `${s}, `);
}

/**
 * Se os textos de todas as pessoas, trocando em cada um o @ e o primeiro nome dela por marcadores, ficam idênticos E o modelo refaz
 * cada texto exatamente (contraprova), devolve o modelo; senão, `null`. Precisa de pelo menos 2 itens, todos do mesmo tipo.
 */
export function detectarModeloUnico(itens: ReadonlyArray<{ tipo: TipoDeDestino; texto: string; pessoa: Pessoa }>): string | null {
  if (itens.length < 2) return null;
  const tipo = itens[0]!.tipo;
  if (!itens.every((i) => i.tipo === tipo)) return null;
  const modelos = itens.map((i) => paraModelo(tipo, i.texto, i.pessoa));
  const modelo = modelos[0]!;
  if (!modelos.every((m) => m === modelo)) return null;
  return itens.every((i) => montarTextoDaPessoa(tipo, modelo, i.pessoa) === i.texto) ? modelo : null;
}

/**
 * Vale a pena ler os nomes para tentar a detecção? Só se os textos têm o mesmo número de palavras e diferem em poucas (no máximo 2):
 * um nome no lugar do outro. Textos diferentes de verdade não gastam leitura nenhuma.
 */
export function podeSerSoOsNomes(textos: readonly string[]): boolean {
  if (textos.length < 2) return false;
  const palavras = textos.map((t) => t.split(/[\s,!.?;:]+/).filter(Boolean));
  const base = palavras[0]!;
  return palavras.every((p) => p.length === base.length && p.filter((w, k) => w !== base[k]).length <= 2);
}
