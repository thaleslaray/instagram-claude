// 0.10.1: de quem é o objeto (mídia ou comentário) que a ferramenta vai ler ou mexer.
//
// Os IDs da Graph são globais: com um token que alcança duas contas, a Meta devolve a mídia ou o comentário de uma delas mesmo quando a
// chamada diz a outra. O token só decide o que dá para ver, não de quem é. Sem esta conferência, o resultado sairia com o rótulo da conta
// pedida e uma escrita (responder, esconder, apagar) agiria pela conta DONA do objeto, com o formulário dizendo a conta errada.
//
// Como se descobre o dono (doc local `docs-meta-instagram`, IG Media e IG Comment):
// - Mídia: o campo `owner` ("Instagram user ID who created the media"; só vem quando quem pergunta também criou a mídia).
// - Comentário: o campo `media` traz `id` e `media_product_type`, sem dono; o dono sai da mídia. Tenta `media{id,owner{id}}` numa leitura só e,
//   se a Meta recusar a expansão, lê a mídia do comentário e depois o dono dela.
// Se a Meta não disser o dono (campo ausente, recusa, erro), vale como sempre: nada é bloqueado nem trocado. Só se age quando o dono é OUTRA
// conta conectada (id igual ao de uma conta do registro): um ID que não bate com nenhuma conta nossa nunca bloqueia.

import { arrobaOuId, type ContaDoRegistro } from "./contas.ts";
import type { Contexto } from "./contexto.ts";

export type TipoDeObjeto = "midia" | "comentario";

/** O que cada ferramenta recebe como objeto: o campo do argumento, o tipo e se só lê (rotula com a conta dona) ou escreve (recusa). */
export type ObjetoDaFerramenta = { campo: string; tipo: TipoDeObjeto; modo: "leitura" | "escrita" } | { lote: true; modo: "escrita" };

export const OBJETOS_POR_FERRAMENTA: Readonly<Record<string, ObjetoDaFerramenta>> = {
  ig_ver_midia: { campo: "midia_id", tipo: "midia", modo: "leitura" },
  ig_listar_comentarios: { campo: "midia_id", tipo: "midia", modo: "leitura" },
  ig_insights_midia: { campo: "midia_id", tipo: "midia", modo: "leitura" },
  ig_ver_comentario: { campo: "comentario_id", tipo: "comentario", modo: "leitura" },
  ig_listar_respostas: { campo: "comentario_id", tipo: "comentario", modo: "leitura" },
  ig_comentar_midia: { campo: "midia_id", tipo: "midia", modo: "escrita" },
  ig_ligar_comentarios: { campo: "midia_id", tipo: "midia", modo: "escrita" },
  ig_responder_comentario: { campo: "comentario_id", tipo: "comentario", modo: "escrita" },
  ig_responder_no_privado: { campo: "comentario_id", tipo: "comentario", modo: "escrita" },
  ig_apagar_comentario: { campo: "comentario_id", tipo: "comentario", modo: "escrita" },
  ig_esconder_comentario: { campo: "comentario_id", tipo: "comentario", modo: "escrita" },
  ig_responder_lote: { lote: true, modo: "escrita" },
};

/** O dono de cada objeto já descoberto (o dono nunca muda). Só guarda o que a Meta disse. */
const donosConhecidos = new WeakMap<object, Map<string, string>>();
const MAXIMO_GUARDADO = 2_000;

function guardados(ctx: Contexto): Map<string, string> {
  let mapa = donosConhecidos.get(ctx.contas);
  if (!mapa) donosConhecidos.set(ctx.contas, (mapa = new Map()));
  return mapa;
}

function lembrar(ctx: Contexto, chave: string, dono: string): void {
  const mapa = guardados(ctx);
  if (mapa.size >= MAXIMO_GUARDADO) mapa.clear();
  mapa.set(chave, dono);
}

const idOuNulo = (v: unknown): string | null => (typeof v === "string" && /^\d+$/.test(v) ? v : null);

async function lerSemFalhar<T>(ctx: Contexto, caminho: string, campos: string, signal?: AbortSignal): Promise<T | null> {
  try {
    await ctx.espacador.esperar(signal);
    return await ctx.graph.get<T>(caminho, { fields: campos }, signal ? { signal } : {});
  } catch (erro) {
    if (signal?.aborted) throw erro;
    return null;
  }
}

/** O dono de uma mídia (IG ID), ou null quando a Meta não diz. Uma leitura, pelo espaçador. */
export async function donoDaMidia(ctx: Contexto, midiaId: string, signal?: AbortSignal): Promise<string | null> {
  const chave = `midia:${midiaId}`;
  const sabido = guardados(ctx).get(chave);
  if (sabido) return sabido;
  const r = await lerSemFalhar<{ owner?: { id?: unknown } }>(ctx, midiaId, "id,owner{id}", signal);
  const dono = idOuNulo(r?.owner?.id);
  if (dono) lembrar(ctx, chave, dono);
  return dono;
}

/** O dono de um comentário (o dono da mídia em que ele está), ou null quando a Meta não diz. */
export async function donoDoComentario(ctx: Contexto, comentarioId: string, signal?: AbortSignal): Promise<string | null> {
  const chave = `comentario:${comentarioId}`;
  const sabido = guardados(ctx).get(chave);
  if (sabido) return sabido;
  let midiaId: string | null = null;
  const direto = await lerSemFalhar<{ media?: { id?: unknown; owner?: { id?: unknown } } }>(ctx, comentarioId, "id,media{id,owner{id}}", signal);
  const donoDireto = idOuNulo(direto?.media?.owner?.id);
  if (donoDireto) {
    lembrar(ctx, chave, donoDireto);
    return donoDireto;
  }
  midiaId = idOuNulo(direto?.media?.id);
  if (!midiaId) {
    // A expansão foi recusada (ou não veio): lê só o `media` do comentário.
    const simples = await lerSemFalhar<{ media?: { id?: unknown } }>(ctx, comentarioId, "id,media", signal);
    midiaId = idOuNulo(simples?.media?.id);
  }
  if (!midiaId) return null;
  const dono = await donoDaMidia(ctx, midiaId, signal);
  if (dono) lembrar(ctx, chave, dono);
  return dono;
}

/** A outra conta conectada que é dona do objeto, ou undefined (mesma conta, dono desconhecido ou conta que não é nossa). */
export async function outraContaDona(base: Contexto, ctx: Contexto, tipo: TipoDeObjeto, id: string, escolhida: ContaDoRegistro, signal?: AbortSignal): Promise<ContaDoRegistro | undefined> {
  const dono = tipo === "midia" ? await donoDaMidia(ctx, id, signal) : await donoDoComentario(ctx, id, signal);
  if (!dono || dono === escolhida.id) return undefined;
  return base.contas.contas.find((c) => c.id === dono);
}

/** A frase de recusa de uma escrita num objeto de outra conta. */
export function fraseDeObjetoDeOutraConta(tipo: TipoDeObjeto, dona: ContaDoRegistro, pedida: ContaDoRegistro): string {
  return `${tipo === "midia" ? "Esta mídia" : "Este comentário"} é da ${arrobaOuId(dona)}, não da ${arrobaOuId(pedida)}: chame com a conta ${arrobaOuId(dona)}.`;
}

interface ItemDeLote {
  tipo?: unknown;
  comentario_id?: unknown;
}

/**
 * Confere o objeto da chamada contra a conta escolhida. Leitura de objeto de outra conta conectada: devolve essa conta (o resultado sai com
 * o rótulo dela e a leitura vai pelo token dela). Escrita: lança a frase de recusa. Sem dono conhecido, ou com uma conta só: undefined.
 */
export async function conferirDonoDoObjeto(base: Contexto, ctx: Contexto, nome: string, args: unknown, escolhida: ContaDoRegistro, signal?: AbortSignal): Promise<ContaDoRegistro | undefined> {
  const objeto = OBJETOS_POR_FERRAMENTA[nome];
  if (!objeto || base.contas.contas.length <= 1) return undefined;
  const a = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  if ("lote" in objeto) {
    const itens = Array.isArray(a.itens) ? (a.itens as ItemDeLote[]) : [];
    for (const [i, item] of itens.entries()) {
      if ((item.tipo !== "comentario" && item.tipo !== "privado") || typeof item.comentario_id !== "string") continue;
      const dona = await outraContaDona(base, ctx, "comentario", item.comentario_id, escolhida, signal);
      if (dona) throw new Error(`Item ${i + 1} (${item.tipo === "privado" ? "privado" : "comentário"} ${item.comentario_id}): ${fraseDeObjetoDeOutraConta("comentario", dona, escolhida)} O lote foi recusado antes do formulário. Nada foi enviado.`);
    }
    return undefined;
  }
  const id = a[objeto.campo];
  if (typeof id !== "string" || id === "") return undefined;
  const dona = await outraContaDona(base, ctx, objeto.tipo, id, escolhida, signal);
  if (!dona) return undefined;
  if (objeto.modo === "escrita") throw new Error(`${fraseDeObjetoDeOutraConta(objeto.tipo, dona, escolhida)} Nada foi feito.`);
  return dona;
}
