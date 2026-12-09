// 0.10.0: a imagem do cartão de DM (e do carrossel de DM).
//
// - `imagem` aceita o caminho de um JPEG ou PNG do computador (até 8 MB): sobe pela mesma hospedagem do post, do carrossel e do story
//   (Uploadcare), com o endereço do prefixo certo do projeto. O PNG sobe como está (o cartão de DM aceita PNG). Ninguém monta endereço do
//   Uploadcare à mão. Sem a chave do Uploadcare, vale a frase de sempre (`mensagemSemUploadcare`).
// - Toda imagem do cartão (a do computador, já hospedada, e a que veio por endereço https) é conferida com um pedido HEAD antes do formulário:
//   precisa responder 200 e ser imagem. Se não, recusa com o motivo e nada é enviado.

import { createHash } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { pareceCaminhoLocal, type ElementoDeCartao, type Enfeites } from "./botoes-e-cartao.ts";
import type { Contexto } from "./contexto.ts";
import { expandirCaminho } from "./ferramentas/comum.ts";
import { exigirHospedagem } from "./hospedagem.ts";
import { daChamada } from "./previa-da-chamada.ts";
import { limpar } from "./segredos.ts";
import { ehJpeg, ehPng, LIMITES } from "./validacao-midia.ts";

export type ResultadoDaConferencia = { ok: true } | { ok: false; motivo: string };

/** Confere que o endereço abre e é uma imagem. Nunca lança: a falha vira `{ ok: false, motivo }`. */
export type ConferidorDeImagem = (url: string, signal?: AbortSignal) => Promise<ResultadoDaConferencia>;

const TEMPO_DA_CONFERENCIA_MS = 10_000;

export interface OpcoesDaConferencia {
  /** Troca o fetch (só os testes; o padrão é o global). */
  fetch?: typeof fetch;
  signal?: AbortSignal;
  tempoMs?: number;
}

/**
 * O pedido de verdade: HEAD; se o servidor não aceita HEAD (405, 403, 501), um GET de poucos bytes. Vale 200 (ou 206 no GET de poucos
 * bytes) com `content-type: image/*`.
 */
export async function conferirImagemPorHttp(url: string, opcoes: OpcoesDaConferencia = {}): Promise<ResultadoDaConferencia> {
  const usarFetch = opcoes.fetch ?? globalThis.fetch;
  const sinal = (): AbortSignal => (opcoes.signal ? AbortSignal.any([opcoes.signal, AbortSignal.timeout(opcoes.tempoMs ?? TEMPO_DA_CONFERENCIA_MS)]) : AbortSignal.timeout(opcoes.tempoMs ?? TEMPO_DA_CONFERENCIA_MS));
  try {
    let resposta = await usarFetch(url, { method: "HEAD", redirect: "follow", signal: sinal() });
    if ([403, 405, 501].includes(resposta.status)) {
      resposta = await usarFetch(url, { method: "GET", redirect: "follow", headers: { range: "bytes=0-1023" }, signal: sinal() });
      await resposta.body?.cancel().catch(() => undefined);
    }
    if (resposta.status !== 200 && resposta.status !== 206) return { ok: false, motivo: `a Meta não conseguiria baixá-la (resposta ${resposta.status})` };
    const tipo = (resposta.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!tipo.startsWith("image/")) return { ok: false, motivo: tipo === "" ? "o endereço não diz que é uma imagem" : `o endereço abre, mas não é uma imagem (${tipo})` };
    return { ok: true };
  } catch (erro) {
    if (opcoes.signal?.aborted) throw opcoes.signal.reason;
    const nome = erro instanceof Error ? erro.name : "";
    return { ok: false, motivo: nome === "TimeoutError" ? "o endereço demorou demais para responder" : limpar(`não consegui abrir o endereço (${erro instanceof Error ? erro.message : String(erro)})`) };
  }
}

const caminhoDoLocal = (imagem: string): string => expandirCaminho(/^file:\/\//i.test(imagem.trim()) ? fileURLToPath(imagem.trim()) : imagem.trim());

/**
 * Deixa as imagens do cartão prontas para ir à Meta: as do computador sobem (JPEG ou PNG, até 8 MB), e todas são conferidas (HEAD).
 * Devolve os enfeites com os endereços https no lugar dos caminhos, `imagensConferidas` e, em `arquivosDasImagens`, de qual arquivo veio
 * cada imagem (a prévia visual a desenha dali). Lança a frase em português, antes de qualquer formulário, e nada é enviado.
 */
export async function resolverImagensDoCartao(ctx: Contexto, enfeites: Enfeites, signal: AbortSignal): Promise<Enfeites> {
  const cartao = enfeites.cartao;
  if (!cartao) return enfeites;
  const onde = (i: number): string => (cartao.length === 1 ? "Cartão" : `Cartão ${i + 1}`);

  // 1. confere os arquivos do computador (nada sobe antes de tudo estar certo)
  const caminhos = new Map<string, string>(); // caminho informado -> caminho absoluto
  for (const [i, e] of cartao.entries()) {
    if (e.imagem === undefined || !pareceCaminhoLocal(e.imagem)) continue;
    const caminho = caminhoDoLocal(e.imagem);
    let tamanho: number;
    try {
      const s = await stat(caminho);
      if (!s.isFile()) throw new Error("não é um arquivo");
      tamanho = s.size;
    } catch {
      throw new Error(`${onde(i)}: não achei a imagem ${caminho}. Nada foi enviado.`);
    }
    if (tamanho > LIMITES.imagemBytes) throw new Error(`${onde(i)}: a imagem ${basename(caminho)} passa de 8 MB. Nada foi enviado.`);
    const arquivo = await open(caminho, "r");
    const cabeca = Buffer.alloc(16);
    try {
      await arquivo.read(cabeca, 0, 16, 0);
    } finally {
      await arquivo.close();
    }
    if (!ehJpeg(cabeca) && !ehPng(cabeca)) throw new Error(`${onde(i)}: a imagem ${basename(caminho)} não é JPEG nem PNG (o cartão aceita só esses dois). Nada foi enviado.`);
    caminhos.set(e.imagem, caminho);
  }
  if (caminhos.size > 0) exigirHospedagem(ctx.hospedagem);

  // 2. sobe cada arquivo uma vez só (o mesmo arquivo em dois cartões vira o mesmo endereço)
  // 0.10.2: com `previa_id`, a foto que `ig_previa` já subiu (e que não mudou desde então) não sobe de novo.
  const aPrevia = daChamada.getStore();
  const enderecos = new Map<string, string>(); // caminho absoluto -> https
  for (const caminho of new Set(caminhos.values())) {
    try {
      const sha256 = aPrevia ? createHash("sha256").update(await readFile(caminho)).digest("hex") : "";
      const jaSubiu = aPrevia?.coleta.enviadas.get(caminho);
      if (jaSubiu && jaSubiu.sha256 === sha256) {
        enderecos.set(caminho, jaSubiu.url);
        continue;
      }
      const url = (await ctx.hospedagem!.enviar(caminho, { aceitaPng: true })).url;
      enderecos.set(caminho, url);
      if (aPrevia?.modo === "previa") aPrevia.coleta.enviadas.set(caminho, { sha256, url });
    } catch (erro) {
      throw new Error(`Não consegui subir a imagem ${basename(caminho)}: ${limpar(erro instanceof Error ? erro.message : String(erro))} Nada foi enviado.`);
    }
  }
  const novo: ElementoDeCartao[] = cartao.map((e) => (e.imagem !== undefined && caminhos.has(e.imagem) ? { ...e, imagem: enderecos.get(caminhos.get(e.imagem)!)! } : e));
  const arquivos = cartao.map((e) => (e.imagem !== undefined ? (caminhos.get(e.imagem) ?? null) : null));

  // 3. confere que cada imagem abre (a hospedada e a que veio por endereço)
  await conferirImagensDoCartao(ctx, novo, signal);
  return { ...enfeites, cartao: novo, imagensConferidas: true, arquivosDasImagens: arquivos };
}

/** Confere (HEAD) que cada imagem do cartão, já em endereço https, abre e é imagem. Lança a frase em português; nada é enviado. */
export async function conferirImagensDoCartao(ctx: Contexto, cartao: readonly ElementoDeCartao[], signal: AbortSignal): Promise<void> {
  const conferir = ctx.conferirImagem ?? ((url, sinal) => conferirImagemPorHttp(url, sinal ? { signal: sinal } : {}));
  const aPrevia = daChamada.getStore();
  const vistas = new Map<string, ResultadoDaConferencia>();
  for (const [i, e] of cartao.entries()) {
    if (e.imagem === undefined) continue;
    // 0.10.2: o endereço que `ig_previa` já conferiu não é conferido de novo na escrita com `previa_id`.
    if (aPrevia?.coleta.conferidas.has(e.imagem)) continue;
    let r = vistas.get(e.imagem);
    if (!r) vistas.set(e.imagem, (r = await conferir(e.imagem, signal)));
    if (!r.ok) throw new Error(`${cartao.length === 1 ? "Cartão" : `Cartão ${i + 1}`}: a imagem não abriu: ${r.motivo}. Nada foi enviado.`);
    if (aPrevia?.modo === "previa") aPrevia.coleta.conferidas.add(e.imagem);
  }
}
